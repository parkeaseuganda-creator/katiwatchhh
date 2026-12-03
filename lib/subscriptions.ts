import { supabase } from './supabase'
import type { SubscriptionPlan } from './supabase'

// Get all subscription plans
export async function getSubscriptionPlans(): Promise<SubscriptionPlan[]> {
  const { data, error } = await supabase
    .from('plans')
    .select('*')
    .eq('active', true)
    .order('sort_order', { ascending: true })
    .order('amount', { ascending: true })

  if (error) {
    console.error('Error fetching subscription plans:', error)
    return []
  }

  return data || []
}

// Get user's subscription status with expiry information
export async function getUserSubscriptionStatus(userId: string): Promise<{
  hasSubscription: boolean;
  isActive: boolean;
  isExpired: boolean;
  subscription?: string;
  expiryDate?: string;
  daysRemaining?: number;
}> {
  try {
    const { data: profile, error } = await supabase
      .from('profiles')
      .select('subscription, subscription_expiry_date')
      .eq('id', userId)
      .single()

    if (error || !profile) {
      return {
        hasSubscription: false,
        isActive: false,
        isExpired: false
      }
    }

    const rawSub = profile.subscription?.trim();
    const hasSubscription = Boolean(rawSub && rawSub.toLowerCase() !== 'free')
    const expiryStr = profile.subscription_expiry_date;
    const expiryDate = expiryStr ? new Date(typeof expiryStr === 'string' ? expiryStr.replace(/ /g, 'T') : expiryStr) : null
    const now = new Date()
    const isNotExpired = Boolean(expiryDate && expiryDate > now)
    const isExpired = Boolean(expiryDate && expiryDate <= now)
    const daysRemaining = expiryDate ? Math.ceil((expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)) : undefined

    return {
      hasSubscription,
      isActive: hasSubscription && isNotExpired,
      isExpired: hasSubscription && isExpired,
      subscription: profile.subscription,
      expiryDate: profile.subscription_expiry_date,
      daysRemaining: daysRemaining && daysRemaining > 0 ? daysRemaining : undefined
    }
  } catch (error) {
    console.error('Error getting subscription status:', error)
    return {
      hasSubscription: false,
      isActive: false,
      isExpired: false
    }
  }
}