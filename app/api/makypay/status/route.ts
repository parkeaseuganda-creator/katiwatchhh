import { NextRequest, NextResponse } from 'next/server';
import { MakyPayService } from '@/lib/makypay';
import { resolveFriendlyPaymentError, PaymentErrorMessages } from '@/lib/payment-errors';
import { getRequestUser } from '@/lib/server-auth';
import { isValidTransactionId } from '@/lib/subscription-activation';

export async function POST(request: NextRequest) {
  try {
    const user = await getRequestUser(request);
    if (!user) {
      return NextResponse.json({ error: 'Authentication required', success: false }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    const transactionId = body?.transactionId;

    // Validated before it is placed in the MakyPay API path.
    if (!isValidTransactionId(transactionId)) {
      return NextResponse.json(
        { error: 'Missing or invalid transactionId', success: false },
        { status: 400 }
      );
    }

    // Single status check — frontend drives the polling loop
    const result = await MakyPayService.checkTransactionStatus(transactionId);

    return NextResponse.json({
      success: true,
      transaction: result,
    });

  } catch (error) {
    console.error('MakyPay status check error:', error);

    const rawError = error instanceof Error ? error.message : 'Status check failed';
    const isTooMany = rawError.includes('429') ||
      rawError.toLowerCase().includes('too many') ||
      rawError.toLowerCase().includes('rate limit');

    return NextResponse.json(
      {
        error: isTooMany ? PaymentErrorMessages.TOO_MANY_ATTEMPTS : resolveFriendlyPaymentError(rawError),
        success: false
      },
      { status: isTooMany ? 429 : 500 }
    );
  }
}
