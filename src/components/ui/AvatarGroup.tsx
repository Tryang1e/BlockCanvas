'use client'

import React from 'react'
import { motion, type Variants } from 'framer-motion'
import { useHydrated } from '@/lib/client-state'
import Image from 'next/image'
import Tooltip from './Tooltip'

export interface AvatarGroupItem {
  name: string
  avatarUrl: string
  creatorName: string
  subdomainUrl?: string
}

interface AvatarGroupProps {
  items: AvatarGroupItem[]
  className?: string
}

export default function AvatarGroup({ items, className = '' }: AvatarGroupProps) {
  const hydrated = useHydrated()
  const host = hydrated ? window.location.host : 'craftopia.work'
  const protocol = hydrated ? window.location.protocol : 'http:'
  const parts = host.split('.')
  const hostDomain = host.includes('localhost') || host.includes('127.0.0.1')
    ? 'localhost:3000' : parts.length >= 3 ? parts.slice(1).join('.') : host

  if (!items || items.length === 0) return null

  // animate-ui의 Overlapping Spring Animation & Y-translate 효과 구현
  const containerVariants: Variants = {
    initial: {},
    hover: {}
  }

  const avatarVariants: Variants = {
    initial: { y: 0, scale: 1 },
    hover: { 
      y: -10, 
      scale: 1.08,
      transition: {
        type: 'spring' as const,
        stiffness: 300,
        damping: 15
      }
    }
  }

  return (
    <motion.div 
      className={`flex items-center -space-x-3.5 hover:space-x-[-8px] transition-all duration-300 pointer-events-auto ${className}`}
      variants={containerVariants}
      initial="initial"
      whileHover="hover"
    >
      {items.map((item, index) => {
        const zIndex = items.length - index
        const avatarSrc = item.avatarUrl || '/default_avatar.png'
        const targetUrl = item.subdomainUrl || `${protocol}//${item.creatorName}.${hostDomain}`

        return (
          <Tooltip key={item.creatorName} text={item.name} position="top">
            <motion.a
              href={targetUrl}
              className="relative w-11 h-11 rounded-full border-[3px] border-[#FAF9F5] bg-[#FAF9F5] shadow-sm overflow-hidden flex-shrink-0 cursor-pointer block hover:z-50"
              style={{ zIndex }}
              variants={avatarVariants}
              whileHover={{ 
                zIndex: 99,
                y: -12,
                scale: 1.15,
                transition: { type: 'spring', stiffness: 350, damping: 12 }
              }}
            >
              <div className="relative w-full h-full rounded-full overflow-hidden bg-neutral-200">
                <Image
                  src={avatarSrc}
                  alt={item.name}
                  fill
                  className="object-cover"
                  sizes="40px"
                />
              </div>
            </motion.a>
          </Tooltip>
        )
      })}
    </motion.div>
  )
}
