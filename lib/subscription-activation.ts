import { supabaseAdmin } from './supabase-admin';
import { MakyPayService, type MakyPayTransactionStatus } from './makypay';

/**
 * Single entry point for turning a paid MakyPay transaction into an active
 * subscription. Used by BOTH the webhook and /api/makypay/complete, so it
 * does not matter which one arrives first: the database function
 * `activate_makypay_transaction` locks the transaction row and is a no-op the
 * second time.
 */

export type ActivationStatus =
  | 'activated'
  | 'already_activated'
  | 'not_completed'
  | 'not_found'
  | 'plan_not_found'
  | 'amount_mismatch'
  | 'invalid_id'
  | 'server_error';

export interface ActivationResult {
  status: ActivationStatus;
  userId?: string;
  plan?: string;
  expiresAt?: string;
  upstreamStatus?: string;
}

// MakyPay transaction ids are UUIDs. Validating the shape also guarantees the
// value can never smuggle PostgREST filter syntax into a query.
const TRANSACTION_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export function isValidTransactionId(id: unknown): id is string {
  return typeof id === 'string' && TRANSACTION_ID_PATTERN.test(id);
}

/**
 * @param verifiedUpstream  a status the caller JUST fetched from the MakyPay
 *   API itself (never one built from a request body); saves a second call.
 */
export async function activateMakyPayTransaction(
  transactionId: string,
  verifiedUpstream?: MakyPayTransactionStatus
): Promise<ActivationResult> {
  if (!isValidTransactionId(transactionId)) {
    return { status: 'invalid_id' };
  }
  if (!supabaseAdmin) {
    console.error('activateMakyPayTransaction: SUPABASE_SERVICE_ROLE_KEY is not set');
    return { status: 'server_error' };
  }

  // 1. Ask MakyPay directly. Nothing the browser or a webhook body says about
  //    the payment status is trusted.
  const upstream = verifiedUpstream ?? await MakyPayService.checkTransactionStatus(transactionId);
  if (!upstream.isCompleted) {
    return { status: 'not_completed', upstreamStatus: upstream.status };
  }

  // 2. Activate atomically in the database (plan, amount check, stacking).
  const { data, error } = await supabaseAdmin.rpc('activate_makypay_transaction', {
    p_uuid: transactionId,
    p_paid_amount: upstream.amount > 0 ? upstream.amount : null,
  });

  if (error || !data) {
    console.error('activateMakyPayTransaction: RPC failed', { transactionId, error });
    return { status: 'server_error' };
  }

  const result: ActivationResult = {
    status: data.status as ActivationStatus,
    userId: data.user_id,
    plan: data.plan,
    expiresAt: data.expires_at,
  };

  if (result.status === 'activated') {
    console.log(`✅ Subscription activated: user ${result.userId}, plan ${result.plan}, until ${result.expiresAt}`);
  } else if (result.status !== 'already_activated') {
    // A completed payment that could not be activated needs a human.
    console.error('CRITICAL: paid transaction could not be activated', { transactionId, ...data });
  }

  return result;
}
