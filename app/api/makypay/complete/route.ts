import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { getRequestUser } from '@/lib/server-auth';
import { activateMakyPayTransaction, isValidTransactionId } from '@/lib/subscription-activation';

/**
 * Activate the subscription for a payment the browser saw complete.
 *
 * Body: { transactionId }
 * Auth: Authorization: Bearer <supabase access token>
 *
 * The plan, price and duration are NOT taken from the request: they come
 * from the plan recorded on the transaction when it was started (see
 * activate_makypay_transaction in the 20261203000000 migration). The webhook
 * calls the same activation, so whichever arrives second is a no-op.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const { transactionId } = body ?? {};

    if (!supabaseAdmin) {
      console.error('SUPABASE_SERVICE_ROLE_KEY is not set — cannot complete subscription');
      return NextResponse.json(
        { error: 'Server configuration error. Please contact support.' },
        { status: 500 }
      );
    }

    const user = await getRequestUser(request, body);
    if (!user) {
      return NextResponse.json(
        { error: 'Your session has expired. Please sign in again — your payment is safe and will still activate.' },
        { status: 401 }
      );
    }

    if (!isValidTransactionId(transactionId)) {
      return NextResponse.json({ error: 'Missing or invalid transactionId' }, { status: 400 });
    }

    // Ownership: the transaction must have been started by this user.
    const { data: txRecord } = await supabaseAdmin
      .from('makypay_transactions')
      .select('user_id')
      .eq('uuid', transactionId)
      .maybeSingle();

    if (!txRecord) {
      return NextResponse.json({ error: 'Transaction not found' }, { status: 404 });
    }
    if (txRecord.user_id !== user.id) {
      console.error('Security alert: user tried to complete another user\'s transaction', {
        transactionId,
        caller: user.id,
      });
      return NextResponse.json({ error: 'Transaction does not belong to this account' }, { status: 403 });
    }

    const result = await activateMakyPayTransaction(transactionId);

    switch (result.status) {
      case 'activated':
      case 'already_activated':
        return NextResponse.json({
          success: true,
          message: 'Subscription activated successfully and access granted immediately',
          expiresAt: result.expiresAt,
        });
      case 'not_completed':
        return NextResponse.json(
          { success: false, error: 'Payment has not been confirmed yet.', status: result.upstreamStatus },
          { status: 409 }
        );
      case 'amount_mismatch':
        return NextResponse.json(
          { success: false, error: 'Payment amount does not match the requested subscription plan.' },
          { status: 400 }
        );
      default:
        return NextResponse.json(
          {
            success: false,
            error: `We received your payment but could not activate it automatically. Please contact support with reference ${transactionId.substring(0, 10)}.`,
          },
          { status: 500 }
        );
    }
  } catch (error) {
    console.error('MakyPay completion error:', error);
    return NextResponse.json(
      { error: 'Subscription completion failed', success: false },
      { status: 500 }
    );
  }
}
