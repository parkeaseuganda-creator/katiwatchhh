import { NextRequest, NextResponse } from 'next/server';
import { MakyPayService } from '@/lib/makypay';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { getRequestUser } from '@/lib/server-auth';
import { resolveFriendlyPaymentError, PaymentErrorMessages } from '@/lib/payment-errors';

/**
 * Start a subscription payment.
 *
 * Body: { planId, phoneNumber?, paymentMethod?: 'mobile_money' | 'card' }
 * Auth: Authorization: Bearer <supabase access token>
 *
 * The user comes from the verified access token and the price comes from the
 * `plans` table. Any userId / amount / description sent by the browser is ignored, so
 * nobody can pay 500 UGX for a yearly plan or start a payment for another user.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const { planId, phoneNumber, paymentMethod } = body ?? {};

    if (!supabaseAdmin) {
      console.error('SUPABASE_SERVICE_ROLE_KEY is not set — cannot start payments');
      return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 500 });
    }

    const user = await getRequestUser(request, body);
    if (!user) {
      return NextResponse.json(
        { error: 'Your session has expired. Please sign in again.' },
        { status: 401 }
      );
    }

    if (!planId || typeof planId !== 'string') {
      return NextResponse.json(
        { error: 'Missing required field: planId. Please refresh the page and try again.' },
        { status: 400 }
      );
    }

    // For mobile money, phone number is required
    if (paymentMethod !== 'card' && !phoneNumber) {
      return NextResponse.json(
        { error: 'Phone number is required for mobile money payments' },
        { status: 400 }
      );
    }

    const { data: plan, error: planError } = await supabaseAdmin
      .from('plans')
      .select('id, name, amount, active')
      .eq('id', planId)
      .maybeSingle();

    if (planError || !plan || plan.active === false) {
      console.error('Payment blocked: unknown or inactive plan', { planId, planError });
      return NextResponse.json({ error: 'This plan is no longer available.' }, { status: 400 });
    }

    const amount = Number(plan.amount);
    const description = `Subscription: ${String(plan.name).trim()}`;

    // Webhook URL so the subscription activates even if the user closes the page.
    // MAKYPAY_WEBHOOK_SECRET is appended so the webhook can reject forged calls.
    // Use the request origin (www.katiwatch.com): the apex domain answers with
    // a 308 redirect, which many webhook senders do not follow.
    const origin = request.nextUrl.origin || process.env.NEXT_PUBLIC_APP_URL || 'https://www.katiwatch.com';
    const webhookSecret = process.env.MAKYPAY_WEBHOOK_SECRET;
    const callbackUrl = `${origin}/api/makypay/webhook${webhookSecret ? `?secret=${encodeURIComponent(webhookSecret)}` : ''}`;

    const result = paymentMethod === 'card'
      ? await MakyPayService.collectCardPayment({
          userId: user.id,
          amount,
          description,
          callbackUrl,
          planId: plan.id,
        })
      : await MakyPayService.collectMobileMoney({
          userId: user.id,
          phoneNumber,
          amount,
          description,
          callbackUrl,
          planId: plan.id,
        });

    return NextResponse.json({
      success: true,
      transaction: result,
    });

  } catch (error) {
    const isUserFacing = error instanceof Error && error.name === 'MakyPayException';
    const rawError = error instanceof Error ? error.message : 'Payment initiation failed';
    const isTooMany = rawError.includes('429') ||
      rawError.toLowerCase().includes('too many') ||
      rawError.toLowerCase().includes('rate limit') ||
      rawError.toLowerCase().includes('in quick succession');

    const errorMessage = isTooMany
      ? PaymentErrorMessages.TOO_MANY_ATTEMPTS
      : (isUserFacing ? resolveFriendlyPaymentError(rawError) : 'Payment initiation failed. Please try again.');

    console.error('MakyPay API error:', {
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });

    return NextResponse.json(
      {
        error: errorMessage,
        success: false
      },
      { status: isTooMany ? 429 : 500 }
    );
  }
}
