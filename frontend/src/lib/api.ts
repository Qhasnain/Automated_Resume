import axios from 'axios'

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || 'http://localhost:10000/api',
  timeout: 20000,
})

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response?.status
    const requestUrl: string = error.config?.url || ''
    const isAuthAttempt =
      requestUrl.includes('/auth/login') ||
      requestUrl.includes('/auth/register') ||
      requestUrl.includes('/auth/google') ||
      requestUrl.includes('/auth/forgot-password') ||
      requestUrl.includes('/auth/reset-password')

    if (status === 401 && !isAuthAttempt) {
      localStorage.removeItem('access_token')
      if (!window.location.pathname.startsWith('/auth')) {
        window.location.href = '/auth?mode=login'
      }
    }
    return Promise.reject(error)
  }
)

export function extractApiError(error: any, fallback = 'Something went wrong. Please try again.'): string {
  if (error?.code === 'ECONNABORTED') {
    return 'The server is taking too long to respond. Please try again in a moment.'
  }

  if (!error?.response) {
    return 'Unable to reach the authentication server. Please check your connection and try again.'
  }

  const detail = error.response?.data?.detail

  if (typeof detail === 'string' && detail.trim()) {
    return detail
  }

  if (Array.isArray(detail) && detail.length > 0) {
    const firstMsg = detail[0]?.msg
    if (typeof firstMsg === 'string' && firstMsg.trim()) {
      return firstMsg.replace(/^Value error,\s*/i, '')
    }
  }

  if (error.response.status >= 500) {
    return 'Authentication service is temporarily unavailable. Please try again shortly.'
  }

  return fallback
}

export default api
