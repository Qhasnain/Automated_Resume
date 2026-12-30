import { useState, useEffect, useRef, useCallback } from 'react'
import { motion } from 'framer-motion'
import {
  Sparkles,
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  Loader2,
} from 'lucide-react'
import { Link, useSearchParams, useNavigate, useLocation } from 'react-router-dom'
import api, { extractApiError } from '../lib/api'
import { useAuth } from '../contexts/AuthContext'

declare global {
  interface Window {
    google?: any
  }
}

type AuthMode = 'login' | 'register' | 'forgot' | 'reset'

const GOOGLE_CLIENT_ID =
  import.meta.env.VITE_GOOGLE_CLIENT_ID ||
  '438131038636-7q0lo7vam38bne94olu4q93ca1u9iogb.apps.googleusercontent.com'

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function parseMode(raw: string | null): AuthMode {
  if (raw === 'register' || raw === 'forgot' || raw === 'reset') return raw
  return 'login'
}

const inputBaseClass =
  'w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm transition-colors focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500'

function Auth() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { login, isAuthenticated } = useAuth()

  const mode = parseMode(searchParams.get('mode'))
  const resetToken = searchParams.get('token') || ''
  const redirectTarget = (location.state as any)?.from?.pathname || '/dashboard'

  const googleBtnRef = useRef<HTMLDivElement>(null)
  const googleWrapperRef = useRef<HTMLDivElement>(null)
  const [googleReady, setGoogleReady] = useState(false)
  const [googleError, setGoogleError] = useState('')

  const [formData, setFormData] = useState({
    fullName: '',
    email: '',
    password: '',
    confirmPassword: '',
  })
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => {
    if (isAuthenticated && (mode === 'login' || mode === 'register')) {
      navigate(redirectTarget, { replace: true })
    }
  }, [isAuthenticated, mode, navigate, redirectTarget])

  useEffect(() => {
    setError('')
    setSuccess('')
    setFieldErrors({})
    setShowPassword(false)
  }, [mode])

  const handleGoogleResponse = useCallback(
    async (response: any) => {
      if (!response?.credential) {
        setError('Google sign-in did not return a credential. Please try again.')
        return
      }
      setLoading(true)
      setError('')
      setSuccess('')
      try {
        const res = await api.post('/auth/google', { credential: response.credential })
        await login(res.data.access_token)
        navigate(redirectTarget, { replace: true })
      } catch (err: any) {
        setError(extractApiError(err, 'Google sign-in failed. Please try again.'))
      } finally {
        setLoading(false)
      }
    },
    [login, navigate, redirectTarget]
  )

  const handleGoogleResponseRef = useRef(handleGoogleResponse)
  useEffect(() => {
    handleGoogleResponseRef.current = handleGoogleResponse
  }, [handleGoogleResponse])

  const renderGoogleButton = useCallback(() => {
    if (!window.google?.accounts?.id || !googleBtnRef.current) return
    const wrapperWidth = googleWrapperRef.current?.getBoundingClientRect().width || 0
    const viewportFallback = Math.max(200, window.innerWidth - 112)
    const measuredWidth = wrapperWidth > 0 ? Math.min(wrapperWidth, viewportFallback) : viewportFallback
    const buttonWidth = Math.max(200, Math.min(Math.floor(measuredWidth), 400))

    googleBtnRef.current.innerHTML = ''
    window.google.accounts.id.renderButton(googleBtnRef.current, {
      theme: 'outline',
      size: 'large',
      width: buttonWidth,
      text: 'continue_with',
      shape: 'rectangular',
      logo_alignment: 'left',
    })
  }, [])

  // Load Google Identity Services once
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) {
      setGoogleError('Google sign-in is not configured.')
      return
    }

    let script: HTMLScriptElement | null = document.querySelector(
      'script[src="https://accounts.google.com/gsi/client"]'
    )
    let created = false

    const initGoogle = () => {
      if (!window.google?.accounts?.id) {
        setGoogleError('Google sign-in could not be loaded right now.')
        return
      }
      try {
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: (resp: any) => handleGoogleResponseRef.current(resp),
          cancel_on_tap_outside: true,
        })
        setGoogleReady(true)
        setGoogleError('')
      } catch {
        setGoogleError('Google sign-in failed to initialize.')
      }
    }

    if (window.google?.accounts?.id) {
      initGoogle()
    } else if (script) {
      script.addEventListener('load', initGoogle)
      script.addEventListener('error', () => setGoogleError('Google sign-in could not be loaded.'))
    } else {
      script = document.createElement('script')
      script.src = 'https://accounts.google.com/gsi/client'
      script.async = true
      script.defer = true
      script.onload = initGoogle
      script.onerror = () => setGoogleError('Google sign-in could not be loaded.')
      document.head.appendChild(script)
      created = true
    }

    return () => {
      if (created && script?.parentNode) {
        script.parentNode.removeChild(script)
      }
    }
  }, [])

  // Render Google button when ready or switching between login/register
  useEffect(() => {
    if (!googleReady || (mode !== 'login' && mode !== 'register')) return
    renderGoogleButton()

    const handleResize = () => renderGoogleButton()
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [googleReady, mode, renderGoogleButton])

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target
    setFormData((prev) => ({ ...prev, [name]: value }))
    if (fieldErrors[name]) {
      setFieldErrors((prev) => ({ ...prev, [name]: '' }))
    }
  }

  const validateForm = (): boolean => {
    const nextErrors: Record<string, string> = {}

    if (mode === 'register') {
      const cleanedName = formData.fullName.trim()
      if (cleanedName.length < 2) {
        nextErrors.fullName = 'Please enter your full name (at least 2 characters).'
      }
    }

    if (mode === 'login' || mode === 'register' || mode === 'forgot') {
      const cleanedEmail = formData.email.trim()
      if (!EMAIL_REGEX.test(cleanedEmail)) {
        nextErrors.email = 'Please enter a valid email address.'
      }
    }

    if (mode === 'login') {
      if (!formData.password) {
        nextErrors.password = 'Please enter your password.'
      }
    }

    if (mode === 'register' || mode === 'reset') {
      if (formData.password.length < 8) {
        nextErrors.password = 'Password must be at least 8 characters long.'
      } else if (new TextEncoder().encode(formData.password).length > 72) {
        nextErrors.password = 'Password must be 72 bytes or fewer.'
      }
    }

    if (mode === 'reset') {
      if (!resetToken) {
        setError('Missing or invalid password reset token. Please request a new reset link.')
        return false
      }
      if (formData.confirmPassword !== formData.password) {
        nextErrors.confirmPassword = 'Passwords do not match.'
      }
    }

    setFieldErrors(nextErrors)
    return Object.keys(nextErrors).length === 0
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setSuccess('')

    if (!validateForm()) return

    setLoading(true)
    try {
      if (mode === 'login') {
        const res = await api.post('/auth/login', {
          email: formData.email.trim().toLowerCase(),
          password: formData.password,
        })
        await login(res.data.access_token)
        navigate(redirectTarget, { replace: true })
        return
      }

      if (mode === 'register') {
        const res = await api.post('/auth/register', {
          full_name: formData.fullName.trim(),
          email: formData.email.trim().toLowerCase(),
          password: formData.password,
        })
        await login(res.data.access_token)
        setSuccess('Account created! Redirecting to your dashboard...')
        navigate('/dashboard', { replace: true })
        return
      }

      if (mode === 'forgot') {
        const res = await api.post('/auth/forgot-password', {
          email: formData.email.trim().toLowerCase(),
        })
        setSuccess(
          res.data?.detail ||
            'If an account exists for that email, we have sent password reset instructions.'
        )
        return
      }

      if (mode === 'reset') {
        const res = await api.post('/auth/reset-password', {
          token: resetToken,
          new_password: formData.password,
        })
        setSuccess(res.data?.detail || 'Your password has been reset. You can now sign in.')
        setFormData((prev) => ({ ...prev, password: '', confirmPassword: '' }))
      }
    } catch (err: any) {
      setError(extractApiError(err, 'An error occurred during authentication. Please try again.'))
    } finally {
      setLoading(false)
    }
  }

  const headingMap: Record<AuthMode, { title: string; subtitle: string; cta: string }> = {
    login: {
      title: 'Welcome back',
      subtitle: 'Enter your details to access your resumes.',
      cta: 'Sign In',
    },
    register: {
      title: 'Create your account',
      subtitle: 'Start engineering your professional resume today.',
      cta: 'Create Account',
    },
    forgot: {
      title: 'Reset your password',
      subtitle: 'Enter your email and we will send you a reset link.',
      cta: 'Send Reset Link',
    },
    reset: {
      title: 'Choose a new password',
      subtitle: 'Enter a strong password of at least 8 characters.',
      cta: 'Update Password',
    },
  }

  const currentCopy = headingMap[mode]
  const showGoogle = mode === 'login' || mode === 'register'

  return (
    <div className="min-h-screen flex w-full bg-[#F8FAFC] text-slate-900">
      {/* LEFT PANEL - Hidden on mobile, 40% width on md+ */}
      <div className="hidden md:flex flex-col justify-between w-[40%] bg-gradient-to-br from-[#2563EB] to-[#1D4ED8] p-12 text-white relative overflow-hidden">
        <div className="absolute top-[-10%] right-[-10%] w-64 h-64 bg-white/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute bottom-[-10%] left-[-10%] w-64 h-64 bg-white/10 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10">
          <Link to="/" className="flex items-center gap-2 mb-16">
            <div className="bg-white p-2 rounded-xl">
              <Sparkles className="text-blue-600 w-6 h-6" />
            </div>
            <span className="text-2xl font-bold font-display tracking-tight text-white">
              ResumeForge AI
            </span>
          </Link>

          <h1 className="text-4xl lg:text-5xl font-bold font-display leading-tight mb-6">
            Build Your Future <br /> With AI
          </h1>

          <p className="text-blue-100 text-lg mb-12 max-w-md">
            Create professional, eye-catching resumes in minutes with our intelligent platform.
          </p>

          <div className="space-y-6">
            <div className="flex items-center gap-4">
              <div className="bg-white/20 p-1 rounded-full">
                <CheckCircle2 className="w-5 h-5 text-white" />
              </div>
              <span className="text-lg font-medium">ATS-Optimized Resumes</span>
            </div>
            <div className="flex items-center gap-4">
              <div className="bg-white/20 p-1 rounded-full">
                <CheckCircle2 className="w-5 h-5 text-white" />
              </div>
              <span className="text-lg font-medium">AI-Powered Writing</span>
            </div>
            <div className="flex items-center gap-4">
              <div className="bg-white/20 p-1 rounded-full">
                <CheckCircle2 className="w-5 h-5 text-white" />
              </div>
              <span className="text-lg font-medium">One-Click Export</span>
            </div>
          </div>
        </div>

        <div className="relative z-10 text-sm text-blue-100/80">
          © {new Date().getFullYear()} ResumeForge AI. All rights reserved.
        </div>
      </div>

      {/* RIGHT PANEL - Explicit light surface regardless of OS dark mode */}
      <div className="flex-1 flex flex-col justify-center items-center p-6 sm:p-12 bg-[#F8FAFC]">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
          className="w-full max-w-md min-w-0 bg-white p-6 sm:p-10 rounded-2xl shadow-sm border border-slate-200 text-slate-900"
        >
          {/* Mobile Logo */}
          <div className="md:hidden flex justify-center mb-6">
            <Link to="/" className="flex items-center gap-2">
              <div className="bg-blue-50 p-2.5 rounded-xl border border-blue-100">
                <Sparkles className="text-blue-600 w-6 h-6" />
              </div>
              <span className="text-xl font-bold font-display text-slate-900">ResumeForge AI</span>
            </Link>
          </div>

          <h2 className="text-3xl font-bold text-center mb-2 font-display text-slate-900">
            {currentCopy.title}
          </h2>
          <p className="text-slate-500 text-center text-sm mb-7">{currentCopy.subtitle}</p>

          {error && (
            <div
              role="alert"
              className="mb-5 p-3.5 bg-red-50 border border-red-200 rounded-xl text-red-700 text-sm flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div
              role="status"
              className="mb-5 p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-700 text-sm flex items-start gap-2.5"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
              <span>{success}</span>
            </div>
          )}

          {showGoogle && (
            <>
              <div ref={googleWrapperRef} className="mb-5 w-full max-w-full overflow-hidden flex flex-col items-center">
                <div
                  ref={googleBtnRef}
                  className="w-full max-w-full flex justify-center min-h-[44px]"
                />
                {googleError && (
                  <p className="mt-2 text-xs text-slate-500 text-center">{googleError}</p>
                )}
              </div>

              <div className="flex items-center gap-4 mb-6 before:flex-1 before:border-t before:border-slate-200 after:flex-1 after:border-t after:border-slate-200">
                <span className="text-[11px] text-slate-500 uppercase tracking-widest font-medium">
                  Or continue with email
                </span>
              </div>
            </>
          )}

          <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
            {mode === 'register' && (
              <div>
                <label
                  htmlFor="auth-full-name"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Full Name
                </label>
                <input
                  id="auth-full-name"
                  type="text"
                  name="fullName"
                  autoComplete="name"
                  value={formData.fullName}
                  onChange={handleInputChange}
                  disabled={loading}
                  aria-invalid={!!fieldErrors.fullName}
                  className={inputBaseClass}
                  placeholder="Jane Doe"
                />
                {fieldErrors.fullName && (
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.fullName}</p>
                )}
              </div>
            )}

            {(mode === 'login' || mode === 'register' || mode === 'forgot') && (
              <div>
                <label
                  htmlFor="auth-email"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Email Address
                </label>
                <input
                  id="auth-email"
                  type="email"
                  name="email"
                  autoComplete="email"
                  value={formData.email}
                  onChange={handleInputChange}
                  disabled={loading}
                  aria-invalid={!!fieldErrors.email}
                  className={inputBaseClass}
                  placeholder="you@example.com"
                />
                {fieldErrors.email && (
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.email}</p>
                )}
              </div>
            )}

            {(mode === 'login' || mode === 'register' || mode === 'reset') && (
              <div>
                <div className="flex justify-between items-center mb-1.5">
                  <label
                    htmlFor="auth-password"
                    className="block text-sm font-medium text-slate-700"
                  >
                    {mode === 'reset' ? 'New Password' : 'Password'}
                  </label>
                  {mode === 'login' && (
                    <Link
                      to="/auth?mode=forgot"
                      className="text-xs text-blue-600 hover:text-blue-700 transition-colors font-medium"
                    >
                      Forgot password?
                    </Link>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    name="password"
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    value={formData.password}
                    onChange={handleInputChange}
                    disabled={loading}
                    aria-invalid={!!fieldErrors.password}
                    className={`${inputBaseClass} pr-11`}
                    placeholder={mode === 'login' ? 'Enter your password' : 'Minimum 8 characters'}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 transition-colors"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {fieldErrors.password && (
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.password}</p>
                )}
              </div>
            )}

            {mode === 'reset' && (
              <div>
                <label
                  htmlFor="auth-confirm-password"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Confirm New Password
                </label>
                <input
                  id="auth-confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  name="confirmPassword"
                  autoComplete="new-password"
                  value={formData.confirmPassword}
                  onChange={handleInputChange}
                  disabled={loading}
                  aria-invalid={!!fieldErrors.confirmPassword}
                  className={inputBaseClass}
                  placeholder="Re-enter your new password"
                />
                {fieldErrors.confirmPassword && (
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.confirmPassword}</p>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full mt-2 min-h-[48px] px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 disabled:cursor-not-allowed text-white font-semibold text-sm shadow-sm hover:shadow-md transition-all flex justify-center items-center gap-2"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Processing...
                </>
              ) : (
                <>
                  {currentCopy.cta}
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>

          <div className="mt-7 text-center text-sm text-slate-500">
            {mode === 'login' && (
              <>
                Don&apos;t have an account?{' '}
                <Link
                  to="/auth?mode=register"
                  className="text-blue-600 hover:text-blue-700 font-semibold transition-colors"
                >
                  Sign up
                </Link>
              </>
            )}
            {mode === 'register' && (
              <>
                Already have an account?{' '}
                <Link
                  to="/auth?mode=login"
                  className="text-blue-600 hover:text-blue-700 font-semibold transition-colors"
                >
                  Log in
                </Link>
              </>
            )}
            {(mode === 'forgot' || mode === 'reset') && (
              <Link
                to="/auth?mode=login"
                className="inline-flex items-center gap-1.5 text-blue-600 hover:text-blue-700 font-semibold transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                Back to sign in
              </Link>
            )}
          </div>
        </motion.div>
      </div>
    </div>
  )
}

export default Auth
