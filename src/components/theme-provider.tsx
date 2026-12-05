'use client'
import React, { createContext, useContext, useEffect, useState } from 'react'
import { MotionConfig } from 'framer-motion'
import { safeStorage } from '@/lib/storage'
import { useHydrated } from '@/lib/client-state'

type Theme = 'dark' | 'light' | 'system'
const ThemeContext = createContext<{theme: Theme, resolvedTheme: 'dark'|'light', setTheme: (t:Theme)=>void}>({theme:'system', resolvedTheme:'light', setTheme:()=>{}})

export function ThemeProvider({children}: {children: React.ReactNode}) {
  const [selectedTheme, setThemeState] = useState<Theme | null>(null)
  const mounted = useHydrated()
  const saved = mounted ? safeStorage.getItem('theme') : null
  const theme = selectedTheme ?? (saved === 'dark' || saved === 'light' ? saved : 'system')
  const resolvedTheme = 'light'

  useEffect(() => {
    if (!mounted) return
    document.documentElement.classList.remove('dark')
  }, [theme, mounted])

  return <ThemeContext.Provider value={{theme, resolvedTheme, setTheme: setThemeState}}><MotionConfig reducedMotion="user">{children}</MotionConfig></ThemeContext.Provider>
}

export const useTheme = () => useContext(ThemeContext)
