import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { MakyPayService } from '@/lib/makypay';
import { activateMakyPayTransaction, isValidTransactionId } from '@/lib/subscription-activation';

/**
 * MakyPay Webhook Handler
 *
 * The webhook is treated only as a hint that "something happened to
 * transaction X". The payload's status is never written to the database
 * directly: we ask the MakyPay API for the real status and act on that.
 * A forged webhook can therefore neither activate a subscription nor
 * mark someone else's payment as completed/failed.
 *
 * Supported events:
 * - collection.completed: Payment received successfully -> activate
 * - collection.failed / collection.cancelled: synced via the status check
 * - disbursement.*: logged only
 */
export async function POST(request: NextRequest) {
  try {
    // Shared secret (defence in depth). /api/makypay/initiate appends
    // ?secret=<MAKYPAY_WEBHOOK_SECRET> to the callback URL it gives MakyPay.
    const webhookSecret = process.env.MAKYPAY_WEBHOOK_SECRET;
    if (webhookSecret) {
      const providedSecret = request.nextUrl.searchParams.get('secret');
      if (providedSecret !== webhookSecret) {
        console.error('MakyPay Webhook: Invalid or missing secret');
        return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
      }
    } else {
      console.warn('MakyPay Webhook: MAKYPAY_WEBHOOK_SECRET is not set — relying on upstream verification only');
    }

    const body = await request.json().catch(() => null);
    const eventType: string | undefined = body?.event_type;
    const transactionUuid: unknown = body?.transaction?.uuid;

    if (!eventType || !body?.transaction) {
      return NextResponse.json({ error: 'Invalid webhook payload' }, { status: 400 });
    }

    if (!isValidTransactionId(transactionUuid)) {
      console.error('MakyPay Webhook: invalid transaction uuid in payload');
      return NextResponse.json({ error: 'Invalid transaction id' }, { status: 400 });
    }

    console.log(`MakyPay Webhook received: ${eventType} for ${transactionUuid}`);

    if (eventType.startsWith('collection.')) {
      // The real status, straight from MakyPay. (For failed payments this
      // call also syncs the verified failure into makypay_transactions.)
      const upstream = await MakyPayService.checkTransactionStatus(transactionUuid);

      // Record the MTN/Airtel reference for support look-ups (verified value only).
      if (supabaseAdmin && upstream.providerReference) {
        await supabaseAdmin
          .from('makypay_transactions')
          .update({ provider_reference: upstream.providerReference })
          .eq('uuid', transactionUuid);
      }

      if (upstream.isCompleted) {
        // Activates atomically; a no-op if /complete already did it.
        const result = await activateMakyPayTransaction(transactionUuid, upstream);
        console.log(`Webhook activation result for ${transactionUuid}: ${result.status}`);
      } else {
        console.log(`Webhook: ${transactionUuid} is ${upstream.status} upstream (event said ${eventType})`);
      }
    } else {
      console.log('MakyPay Webhook: event ignored:', eventType);
    }

    return NextResponse.json({
      success: true,
      message: 'Webhook processed successfully',
    });

  } catch (error) {
    console.error('MakyPay webhook error:', error);

    // Return success even on error to prevent retries
    return NextResponse.json({
      success: true,
      message: 'Webhook received',
    });
  }
}
