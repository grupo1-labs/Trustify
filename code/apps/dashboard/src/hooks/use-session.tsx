import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { forget, signIn as walletSignIn, storedSession, type Session } from '@/lib/wallet'

type SessionContext = {
  session: Session | null
  signingIn: boolean
  error: string | null
  signIn: () => Promise<Session | null>
  signOut: () => void
}

const Context = createContext<SessionContext | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(storedSession)
  const [signingIn, setSigningIn] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const signIn = useCallback(async () => {
    setSigningIn(true)
    setError(null)
    try {
      const next = await walletSignIn()
      setSession(next)
      return next
    } catch (caught) {
      const message = (caught as { message?: string }).message ?? 'Sign-in failed.'
      setError(/reject|denied/i.test(message) ? 'You rejected the signature in the wallet.' : message)
      return null
    } finally {
      setSigningIn(false)
    }
  }, [])

  const signOut = useCallback(() => {
    forget()
    setSession(null)
  }, [])

  const value = useMemo(() => ({ session, signingIn, error, signIn, signOut }), [session, signingIn, error, signIn, signOut])
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useSession() {
  const context = useContext(Context)
  if (!context) throw new Error('useSession must be used inside SessionProvider')
  return context
}
