"use client";

import { useAuth } from './AuthProvider';
import AuthRequiredModal, { useAuthCheck } from './AuthRequiredModal';

interface AuthGuardProps {
  children?: React.ReactNode;
  action: 'play' | 'download';
  requirePremium?: boolean;
}

/** Renders children only for signed-in (and, if required, premium) users. */
export default function AuthGuard({ children, action, requirePremium = false }: AuthGuardProps) {
  const { loading } = useAuth();
  const { checkAuth } = useAuthCheck();

  if (loading) {
    return (
      <div className="flex items-center justify-center p-4">
        <span className="inline-flex items-center justify-center font-bold tracking-widest text-2xl text-[#E50914]">
          <span className="animate-bounce" style={{ animationDelay: "0ms" }}>.</span>
          <span className="animate-bounce" style={{ animationDelay: "150ms" }}>.</span>
          <span className="animate-bounce" style={{ animationDelay: "300ms" }}>.</span>
        </span>
      </div>
    );
  }

  if (!checkAuth(requirePremium).allowed) {
    return (
      <AuthRequiredModal
        isOpen={true}
        onClose={() => {}}
        action={action}
        requirePremium={requirePremium}
      />
    );
  }

  return <>{children}</>;
}
