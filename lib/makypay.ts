import { supabase } from './supabase';
import { supabaseAdmin } from './supabase-admin';
import { resolveFriendlyPaymentError, PaymentErrorMessages } from './payment-errors';

/**
 * MakyPay API client (https://wire.makylegacy.com/api-docs).
 *
 * Collections via MTN Mobile Money (077, 078, 076, 039), Airtel Money
 * (070, 074, 075) and cards. Follows MakyPay's integration rules:
 * - a fresh UUID v4 `reference` for every payment;
 * - never treat the create response as paid: confirm with
 *   GET /transactions/{uuid} (see lib/subscription-activation.ts);
 * - on a timeout or 5xx, look the payment up by its reference before
 *   creating a new one (the customer may already have a prompt);
 * - errors come back in a `detail` field.
 */
export class MakyPayService {
  private static readonly BASE_URL = 'https://wire-api.makylegacy.com/api/v1';

  // API Credentials - Store these in environment variables
  private static readonly API_KEY = process.env.MAKYPAY_API_KEY || '';
  private static readonly API_SECRET = process.env.MAKYPAY_API_SECRET || '';
  private static readonly BASE64_AUTH = process.env.MAKYPAY_BASE64_AUTH || '';

  /**
   * Get Authorization header
   * Uses pre-encoded Base64 header if available, otherwise encodes API_KEY:API_SECRET
   */
  private static getAuthHeader(): string {
    if (this.BASE64_AUTH) {
      return `Basic ${this.BASE64_AUTH}`;
    }
    
    if (this.API_KEY && this.API_SECRET) {
      const credentials = Buffer.from(`${this.API_KEY}:${this.API_SECRET}`).toString('base64');
      return `Basic ${credentials}`;
    }
    
    throw new MakyPayException('MakyPay API credentials not configured');
  }

  /**
   * Validate and format phone number for Uganda
   * Format: 256XXXXXXXXX (12 digits total)
   */
  static formatPhoneNumber(phoneNumber: string): string {
    // Remove any non-digit characters
    phoneNumber = phoneNumber.replace(/\D/g, '');

    // Ensure Uganda country code (256)
    const countryCode = '256';

    if (!phoneNumber.startsWith(countryCode)) {
      // Remove leading zero if present
      if (phoneNumber.startsWith('0')) {
        phoneNumber = phoneNumber.substring(1);
      }
      phoneNumber = countryCode + phoneNumber;
    }

    // Validate length (256 + 9 digits = 12 total)
    if (phoneNumber.length !== 12) {
      throw new MakyPayException('Invalid phone number format. Expected 12 digits (256XXXXXXXXX)');
    }

    return phoneNumber;
  }

  /**
   * Determine mobile money provider based on phone number prefix
   * 
   * MakyPay officially supported prefixes:
   * MTN: 077, 078, 076, 039
   * Airtel: 070, 074, 075
   */
  static getProviderFromPhone(phoneNumber: string): string {
    const formatted = this.formatPhoneNumber(phoneNumber);

    // MTN: 256 + (77, 78, 76, 39) — per MakyPay API spec
    if (/^256(77|78|76|39)/.test(formatted)) {
      return 'mtn';
    }

    // Airtel: 256 + (70, 74, 75) — per MakyPay API spec
    if (/^256(70|74|75)/.test(formatted)) {
      return 'airtel';
    }

    // Reject unsupported prefixes instead of silently defaulting
    const prefix = formatted.substring(3, 5);
    throw new MakyPayException(
      `Unsupported phone prefix (0${prefix}). MakyPay supports MTN (077/078/076/039) and Airtel (070/074/075) only.`
    );
  }

  /**
   * Get account balance
   */
  static async getBalance(): Promise<MakyPayBalanceResponse> {
    try {
      const response = await fetch(`${this.BASE_URL}/wallet/balance`, {
        method: 'GET',
        headers: {
          'Authorization': this.getAuthHeader(),
          'Accept': 'application/json',
        },
      });

      const data = await response.json();

      if (!response.ok) {
        throw new MakyPayException(
          data.message || `HTTP Error: ${response.status} - ${response.statusText}`
        );
      }

      return data;
    } catch (e) {
      if (e instanceof MakyPayException) throw e;
      throw new MakyPayException(`Failed to get balance: ${e}`);
    }
  }

  /**
   * Extract a human-readable error message from a MakyPay API response.
   * Checks multiple possible fields since error format may vary.
   */
  private static extractErrorMessage(data: any, httpStatus: number): string {
    // MakyPay documents errors as `detail`: a string, an object with a
    // `message` (e.g. KYC_REQUIRED), or (422) a list of invalid fields.
    const detail = data?.detail;
    const detailMessage =
      typeof detail === 'string' ? detail :
      Array.isArray(detail) ? detail.map((d: any) => d?.msg || d?.message || JSON.stringify(d)).join('; ') :
      detail?.message || null;
    return (
      detailMessage ||
      data?.message ||
      data?.error ||
      data?.data?.message ||
      (Array.isArray(data?.errors) ? data.errors.join('; ') : null) ||
      (typeof data?.errors === 'string' ? data.errors : null) ||
      `API request failed with status ${httpStatus}`
    );
  }

  /** Parse a MakyPay response body, tolerating non-JSON error pages. */
  private static async readJson(response: Response, label: string): Promise<any> {
    if (typeof response.text !== 'function') return response.json();
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      console.error(`${label}: non-JSON response`, text.substring(0, 500));
      if (response.status === 429 || text.includes('429') || text.toLowerCase().includes('too many')) {
        throw new MakyPayException(PaymentErrorMessages.TOO_MANY_ATTEMPTS);
      }
      throw new MakyPayException(`MakyPay returned invalid response (HTTP ${response.status})`);
    }
  }

  /**
   * Look a collection up by our reference (GET /collections/collect-money/{reference}).
   * Returns the response body if MakyPay knows the payment, otherwise null.
   */
  private static async findCollectionByReference(reference: string): Promise<any | null> {
    try {
      const response = await fetch(
        `${this.BASE_URL}/collections/collect-money/${encodeURIComponent(reference)}`,
        { headers: { 'Authorization': this.getAuthHeader(), 'Accept': 'application/json' } }
      );
      if (!response.ok) return null;
      const data = await response.json();
      return data?.data?.transaction?.uuid ? data : null;
    } catch {
      return null;
    }
  }

  /**
   * POST /collections/collect-money and return the success body.
   * If the request times out or MakyPay answers 5xx, the payment may still
   * have been created, so we look it up by reference first (MakyPay rule 5):
   * creating a second one could prompt the customer twice.
   */
  private static async postCollection(formData: URLSearchParams, reference: string, label: string): Promise<any> {
    let response: Response;
    try {
      response = await fetch(`${this.BASE_URL}/collections/collect-money`, {
        method: 'POST',
        headers: {
          'Authorization': this.getAuthHeader(),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formData.toString(),
        signal: AbortSignal.timeout(25_000),
      });
    } catch (networkError) {
      const existing = await this.findCollectionByReference(reference);
      if (existing) return existing;
      throw new MakyPayException(`Could not reach MakyPay: ${networkError}`);
    }

    if (response.status === 429) {
      throw new MakyPayException(PaymentErrorMessages.TOO_MANY_ATTEMPTS);
    }
    if (response.status >= 500) {
      const existing = await this.findCollectionByReference(reference);
      if (existing) return existing;
    }

    const data = await this.readJson(response, label);
    console.log(`${label} response:`, JSON.stringify(data));

    if (!response.ok || data?.status !== 'success') {
      const errorMsg = this.extractErrorMessage(data, response.status);
      console.error(`${label} FAILED:`, { httpStatus: response.status, extractedError: errorMsg });
      if (String(errorMsg).includes('429') || String(errorMsg).toLowerCase().includes('too many')) {
        throw new MakyPayException(PaymentErrorMessages.TOO_MANY_ATTEMPTS);
      }
      throw new MakyPayException(errorMsg);
    }
    return data;
  }

  /**
   * The amount to compare with the plan price. MakyPay may report
   * `requested_amount` (what we asked for) next to `raw`, `fee` and
   * `net_amount`; prefer it so a fee can never look like an underpayment.
   */
  private static amountOf(amount: any): number {
    const value = Number(amount?.requested_amount ?? amount?.raw ?? 0);
    return Number.isFinite(value) ? value : 0;
  }

  /**
   * Initiate mobile money collection
   */
  static async collectMobileMoney(params: {
    userId: string;
    phoneNumber: string;
    amount: number;
    description: string;
    reference?: string;
    callbackUrl?: string;
    planId?: string;
  }): Promise<MakyPayCollectionResult> {
    try {
      const { userId, phoneNumber, amount, description, reference, callbackUrl, planId } = params;

      // Validate amount (500 - 10,000,000 UGX)
      if (amount < 500 || amount > 10000000) {
        throw new MakyPayException('Amount must be between 500 and 10,000,000 UGX');
      }

      const formattedPhone = this.formatPhoneNumber(phoneNumber);
      const provider = this.getProviderFromPhone(formattedPhone);
      
      // Generate UUID v4 reference if not provided
      const uniqueReference = reference || this.generateUUID();

      // Ensure amount is an integer (MakyPay expects whole UGX)
      const intAmount = Math.round(amount);

      // Prepare form data (per MakyPay API docs: application/x-www-form-urlencoded)
      const formData = new URLSearchParams();
      formData.append('phone_number', formattedPhone);
      formData.append('amount', intAmount.toString());
      formData.append('country', 'UG');
      formData.append('reference', uniqueReference);
      formData.append('description', description.substring(0, 255)); // Max 255 chars

      if (callbackUrl) {
        formData.append('callback_url', callbackUrl);
      }

      console.log('MakyPay Collection Request:', { provider, amount: intAmount, reference: uniqueReference });
      const data = await this.postCollection(formData, uniqueReference, 'MakyPay Collection');

      const result: MakyPayCollectionResult = {
        uuid: data.data.transaction.uuid,
        reference: data.data.transaction.reference,
        status: data.data.transaction.status,
        amount: this.amountOf(data.data.collection.amount),
        currency: data.data.collection.amount.currency,
        provider: data.data.collection.provider,
        phoneNumber: data.data.collection.phone_number,
        description,
        isCompleted: data.data.transaction.status === 'completed',
        isFailed: data.data.transaction.status === 'failed',
        isPending: data.data.transaction.status === 'processing',
        displayStatus: this.getDisplayStatus(data.data.transaction.status),
      };

      // Store transaction in database
      await this.storeTransaction(userId, result, planId);

      return result;
    } catch (e) {
      if (e instanceof MakyPayException) throw e;
      throw new MakyPayException(`Failed to initiate collection: ${e}`);
    }
  }

  /**
   * Initiate card payment collection
   */
  static async collectCardPayment(params: {
    userId: string;
    amount: number;
    description: string;
    reference?: string;
    callbackUrl?: string;
    planId?: string;
  }): Promise<MakyPayCardCollectionResult> {
    try {
      const { userId, amount, description, reference, callbackUrl, planId } = params;

      // Validate amount
      if (amount < 500 || amount > 10000000) {
        throw new MakyPayException('Amount must be between 500 and 10,000,000 UGX');
      }

      const uniqueReference = reference || this.generateUUID();
      const intAmount = Math.round(amount);

      const formData = new URLSearchParams();
      formData.append('method', 'card');
      formData.append('amount', intAmount.toString());
      formData.append('country', 'UG');
      formData.append('reference', uniqueReference);
      formData.append('description', description.substring(0, 255));

      if (callbackUrl) {
        formData.append('callback_url', callbackUrl);
      }

      console.log('MakyPay Card Collection Request:', { amount: intAmount, reference: uniqueReference });
      const data = await this.postCollection(formData, uniqueReference, 'MakyPay Card Collection');

      const result: MakyPayCardCollectionResult = {
        uuid: data.data.transaction.uuid,
        reference: data.data.transaction.reference,
        status: data.data.transaction.status,
        amount: this.amountOf(data.data.collection.amount),
        currency: data.data.collection.amount.currency,
        provider: data.data.collection.provider,
        redirectUrl: data.data.redirect_url,
        description,
        isCompleted: data.data.transaction.status === 'completed',
        isFailed: data.data.transaction.status === 'failed',
        isPending: data.data.transaction.status === 'processing',
        displayStatus: this.getDisplayStatus(data.data.transaction.status),
      };

      // Store transaction in database
      await this.storeCardTransaction(userId, result, planId);

      return result;
    } catch (e) {
      if (e instanceof MakyPayException) throw e;
      throw new MakyPayException(`Failed to initiate card payment: ${e}`);
    }
  }

  /**
   * Check transaction status
   */
  static async checkTransactionStatus(transactionId: string): Promise<MakyPayTransactionStatus> {
    try {
      const response = await fetch(`${this.BASE_URL}/transactions/${transactionId}`, {
        method: 'GET',
        headers: {
          'Authorization': this.getAuthHeader(),
          'Accept': 'application/json',
        },
      });

      // Rate limited: report "still pending" so the caller just polls again.
      if (response.status === 429) return this.pendingStatus(transactionId);

      let data: any;
      try {
        data = await this.readJson(response, 'MakyPay status');
      } catch (e) {
        if (e instanceof MakyPayException && e.message === PaymentErrorMessages.TOO_MANY_ATTEMPTS) {
          return this.pendingStatus(transactionId);
        }
        throw e;
      }

      if (!response.ok) {
        throw new MakyPayException(this.extractErrorMessage(data, response.status));
      }

      const tx = data?.data?.transaction;
      const collection = data?.data?.collection;
      const details = data?.data?.details;
      const status = tx?.status || 'processing';
      const rawError = tx?.error_message || tx?.failure_reason || tx?.message || details?.message || details?.error || null;
      const friendlyError = status === 'failed' ? resolveFriendlyPaymentError(rawError) : null;

      const result: MakyPayTransactionStatus = {
        uuid: tx?.uuid || transactionId,
        reference: tx?.reference || '',
        status: status,
        amount: this.amountOf(tx?.amount ?? collection?.amount),
        currency: tx?.amount?.currency || collection?.amount?.currency || 'UGX',
        provider: tx?.provider || collection?.provider || details?.provider || '',
        providerReference: tx?.provider_reference || collection?.provider_reference || details?.provider_reference || undefined,
        isCompleted: status === 'completed',
        isFailed: status === 'failed',
        isPending: status === 'processing',
        displayStatus: this.getDisplayStatus(status),
        errorMessage: friendlyError,
      };

      // Synchronize failed terminal status directly to the database so failed records don't stay in "processing"
      if (result.isFailed) {
        await this.updateTransactionStatus(
          result.uuid,
          result.status,
          result.errorMessage || null
        );
      }

      return result;
    } catch (e) {
      if (e instanceof MakyPayException) throw e;
      throw new MakyPayException(`Failed to check transaction status: ${e}`);
    }
  }

  private static pendingStatus(transactionId: string): MakyPayTransactionStatus {
    return {
      uuid: transactionId,
      reference: '',
      status: 'processing',
      amount: 0,
      currency: 'UGX',
      provider: '',
      isCompleted: false,
      isFailed: false,
      isPending: true,
      displayStatus: 'Pending',
      errorMessage: null,
    };
  }

  // Subscription activation lives in lib/subscription-activation.ts
  // (activateMakyPayTransaction), shared by the webhook and /complete route.

  /**
   * Store transaction in Supabase database
   */
  private static async storeTransaction(
    userId: string,
    result: MakyPayCollectionResult,
    planId?: string
  ): Promise<void> {
    try {
      if (!supabaseAdmin) {
        console.warn('storeTransaction: supabaseAdmin not available, transaction record may not be stored due to RLS');
      }
      const dbClient = supabaseAdmin || supabase;
      const { error } = await dbClient
        .from('makypay_transactions')
        .insert({
          user_id: userId,
          uuid: result.uuid,
          reference: result.reference,
          amount: result.amount,
          currency: result.currency,
          phone_number: result.phoneNumber,
          provider: result.provider,
          status: result.status,
          description: result.description,
          ...(planId ? { plan_id: planId } : {}),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });

      if (error) {
        console.error('Failed to store transaction:', error);
        // Don't throw here as this shouldn't fail the main payment flow
      }
    } catch (e) {
      console.error('Failed to store transaction:', e);
    }
  }

  /**
   * Store card transaction in database
   */
  private static async storeCardTransaction(
    userId: string,
    result: MakyPayCardCollectionResult,
    planId?: string
  ): Promise<void> {
    try {
      if (!supabaseAdmin) {
        console.warn('storeCardTransaction: supabaseAdmin not available, transaction record may not be stored due to RLS');
      }
      const dbClient = supabaseAdmin || supabase;
      const { error } = await dbClient
        .from('makypay_transactions')
        .insert({
          user_id: userId,
          uuid: result.uuid,
          reference: result.reference,
          amount: result.amount,
          currency: result.currency,
          provider: result.provider,
          status: result.status,
          description: result.description,
          redirect_url: result.redirectUrl,
          ...(planId ? { plan_id: planId } : {}),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });

      if (error) {
        console.error('Failed to store card transaction:', error);
      }
    } catch (e) {
      console.error('Failed to store card transaction:', e);
    }
  }

  /**
   * Update transaction status in database
   */
  static async updateTransactionStatus(
    transactionId: string,
    status: string,
    errorMessage: string | null
  ): Promise<void> {
    try {
      if (!supabaseAdmin) {
        console.warn('updateTransactionStatus: supabaseAdmin not available, status update may fail due to RLS');
      }
      const dbClient = supabaseAdmin || supabase;

      // Terminal state protection: Never overwrite a completed transaction with failed/cancelled
      const { data: existing } = await dbClient
        .from('makypay_transactions')
        .select('status')
        .eq('uuid', transactionId)
        .maybeSingle();

      if (existing?.status === 'completed' && status !== 'completed') {
        console.log(`updateTransactionStatus: Transaction ${transactionId} is already completed. Skipping update to ${status}.`);
        return;
      }

      const updateData: Record<string, any> = {
        status,
        updated_at: new Date().toISOString(),
      };

      if (errorMessage) {
        updateData.error_message = errorMessage;
      }

      const { error } = await dbClient
        .from('makypay_transactions')
        .update(updateData)
        .eq('uuid', transactionId);

      if (error) {
        console.error('Failed to update transaction status:', error);
      }
    } catch (e) {
      console.error('Failed to update transaction status:', e);
    }
  }

  /**
   * Generate UUID v4
   */
  private static generateUUID(): string {
    return crypto.randomUUID();
  }

  /**
   * Get display status
   */
  private static getDisplayStatus(status: string): string {
    switch (status.toLowerCase()) {
      case 'completed':
      case 'succeeded':
        return 'Completed';
      case 'failed':
        return 'Failed';
      case 'processing':
      case 'pending':
        return 'Pending';
      default:
        return status;
    }
  }
}

/**
 * Types for MakyPay API
 */
export interface MakyPayBalanceResponse {
  status: string;
  data: {
    balance: {
      formatted: string;
      raw: number;
      currency: string;
    };
  };
}

export interface MakyPayCollectionResult {
  uuid: string;
  reference: string;
  status: string;
  amount: number;
  currency: string;
  provider: string;
  phoneNumber: string;
  description: string;
  isCompleted: boolean;
  isFailed: boolean;
  isPending: boolean;
  displayStatus: string;
}

export interface MakyPayCardCollectionResult {
  uuid: string;
  reference: string;
  status: string;
  amount: number;
  currency: string;
  provider: string;
  redirectUrl: string;
  description: string;
  isCompleted: boolean;
  isFailed: boolean;
  isPending: boolean;
  displayStatus: string;
}

export interface MakyPayTransactionStatus {
  uuid: string;
  reference: string;
  status: string;
  amount: number;
  currency: string;
  provider: string;
  providerReference?: string;
  isCompleted: boolean;
  isFailed: boolean;
  isPending: boolean;
  displayStatus: string;
  errorMessage?: string | null;
}

/**
 * Exception class for MakyPay operations
 */
export class MakyPayException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MakyPayException';
  }
}
