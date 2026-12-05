'use client'

import Image from 'next/image'
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, Loader2, Plus, Save, X } from 'lucide-react'
import { updateProfileAction } from '@/app/actions/profile'
import { normalizePortfolioTemplate, type PortfolioTemplateId } from '@/lib/portfolioTemplates'
import TemplatePicker from './TemplatePicker'
import styles from './SettingsForm.module.css'

const PROFILE_FIELDS = ['display_name', 'headline', 'about_text', 'contact_email', 'youtube_url', 'twitter_url', 'instagram_url', 'patreon_url', 'footer_title', 'footer_subtitle', 'theme_bg_color', 'theme_bg_effect'] as const
type ProfileField = (typeof PROFILE_FIELDS)[number]
type SnsSettings = Record<string, unknown> & { recommended_creators?: string[]; discordHandle?: string }
type SettingsProfile = Record<ProfileField, string | null> & {
  creator_name: string
  sns_settings?: SnsSettings
  template?: string
}
type Creator = { creator_name: string; display_name: string | null; avatar_url: string | null }

function initialFields(profile: SettingsProfile): Record<ProfileField, string> {
  return {
    display_name: profile.display_name || '',
    headline: profile.headline || '',
    about_text: (profile.about_text || '').replace(/\r\n?/g, '\n'),
    contact_email: profile.contact_email || '',
    youtube_url: profile.youtube_url || '',
    twitter_url: profile.twitter_url || '',
    instagram_url: profile.instagram_url || '',
    patreon_url: profile.patreon_url || '',
    footer_title: profile.footer_title || '',
    footer_subtitle: profile.footer_subtitle || '',
    theme_bg_color: profile.theme_bg_color || '#222222',
    theme_bg_effect: profile.theme_bg_effect?.split('|')[0] || 'none',
  }
}

// Compare the visible settings, including implicit defaults. Preserve other SNS data when saving.
function settingsSnapshot(fields: Record<ProfileField, string>, sns: SnsSettings, template: PortfolioTemplateId) {
  return JSON.stringify({
    fields,
    template,
    sns: {
      discord: sns.discord === true,
      youtube: sns.youtube === true,
      twitter: sns.twitter === true,
      instagram: sns.instagram === true,
      patreon: sns.patreon === true,
      custom_cursor: sns.custom_cursor !== false,
      custom_scrollbar: sns.custom_scrollbar === true,
      discordHandle: sns.discordHandle || '',
      recommended_creators: sns.recommended_creators || [],
    },
  })
}

export default function SettingsForm({ profile, allCreators = [] }: { profile: SettingsProfile, allCreators?: Creator[] }) {
  const formId = useId()
  const submittingRef = useRef(false)
  const [isLoading, setIsLoading] = useState(false)
  const [successMsg, setSuccessMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [fields, setFields] = useState(() => initialFields(profile))

  const defaultSns = {
    discord: false,
    youtube: false,
    twitter: false,
    instagram: false,
    patreon: false,
  }

  const [snsSettings, setSnsSettings] = useState<SnsSettings>(
    profile.sns_settings && Object.keys(profile.sns_settings).length > 0
      ? profile.sns_settings
      : defaultSns
  )

  // 레이아웃 템플릿 — savedTemplate 은 '저장된 값'을 따로 들고 있다가 저장 성공 시에만 따라간다
  // (선택만 하고 저장하지 않은 상태를 사용자에게 알려주기 위한 기준점).
  const [template, setTemplate] = useState<PortfolioTemplateId>(normalizePortfolioTemplate(profile.template))
  const [savedTemplate, setSavedTemplate] = useState<PortfolioTemplateId>(normalizePortfolioTemplate(profile.template))
  const snapshot = settingsSnapshot(fields, snsSettings, template)
  const [savedSnapshot, setSavedSnapshot] = useState(snapshot)
  const hasChanges = snapshot !== savedSnapshot

  useEffect(() => {
    if (!successMsg) return
    const timer = window.setTimeout(() => setSuccessMsg(''), 3000)
    return () => window.clearTimeout(timer)
  }, [successMsg])

  const updateField = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value } = event.target
    if (PROFILE_FIELDS.includes(name as ProfileField)) {
      setFields(previous => ({ ...previous, [name]: value }))
    }
  }

  const [searchQuery, setSearchQuery] = useState('')
  const recommendedCreators: string[] = snsSettings.recommended_creators || []

  const peerCandidates = allCreators.filter((c) =>
    !recommendedCreators.includes(c.creator_name) &&
    (searchQuery === '' ||
      c.display_name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.creator_name?.toLowerCase().includes(searchQuery.toLowerCase())
    )
  )

  const addRecommendedCreator = (username: string) => {
    if (recommendedCreators.includes(username)) return
    setSnsSettings(prev => ({
      ...prev,
      recommended_creators: [...recommendedCreators, username]
    }))
    setSearchQuery('')
  }

  const removeRecommendedCreator = (username: string) => {
    setSnsSettings(prev => ({
      ...prev,
      recommended_creators: recommendedCreators.filter(name => name !== username)
    }))
  }

  const toggleSns = (key: string) => {
    setSnsSettings(prev => ({ ...prev, [key]: !prev[key] }))
  }

  // 명시적 boolean 설정용(커서/스크롤바 토글처럼 기본값 의미가 다른 키에 사용)
  const setSnsValue = (key: string, value: boolean) => {
    setSnsSettings(prev => ({ ...prev, [key]: value }))
  }

  // 커서는 기본 ON(명시적 false일 때만 꺼짐), 스크롤바는 기본 OFF(명시적 true일 때만 켜짐)
  const cursorOn = snsSettings.custom_cursor !== false
  const scrollbarOn = snsSettings.custom_scrollbar === true

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submittingRef.current || !hasChanges) return
    const submittedSnapshot = snapshot
    const submittedTemplate = template
    const formData = new FormData(e.currentTarget)
    formData.append('creator_name', profile.creator_name)
    formData.append('sns_settings', JSON.stringify(snsSettings))
    submittingRef.current = true
    setIsLoading(true)
    setSuccessMsg('')
    setErrorMsg('')
    try {
      const result = await updateProfileAction(formData)
      if (!result.success) throw new Error('Profile save failed')
      // Only mark the submitted values as saved; edits made while waiting stay dirty.
      setSavedSnapshot(submittedSnapshot)
      setSavedTemplate(submittedTemplate)
      setSuccessMsg('설정이 성공적으로 저장되었습니다.')
    } catch (err) {
      setErrorMsg('저장하지 못했습니다. 입력한 내용은 유지됩니다. 다시 시도해 주세요.')
      console.error(err)
    } finally {
      submittingRef.current = false
      setIsLoading(false)
    }
  }

  return (
    <form id={formId} onSubmit={handleSubmit} className={`${styles.form} space-y-10 ${hasChanges || isLoading ? styles.hasPendingChanges : ''}`}>

      {/* Section: Basic Info */}
      <section>
        <h2 className="text-lg font-bold border-b border-neutral-100 pb-3 mb-5">기본 정보</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label htmlFor={`${formId}-display_name`} className="block text-[11px] font-bold mb-1.5 text-neutral-500 uppercase tracking-wide">표시 이름 (Display Name)</label>
            <input id={`${formId}-display_name`} name="display_name" value={fields.display_name} onChange={updateField} required className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm" />
          </div>
          <div>
            <label htmlFor={`${formId}-headline`} className="block text-[11px] font-bold mb-1.5 text-neutral-500 uppercase tracking-wide">직업 / 한 줄 소개 (Headline)</label>
            <input id={`${formId}-headline`} name="headline" value={fields.headline} onChange={updateField} placeholder="Minecraft Level Designer" className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm" />
          </div>
          <div className="md:col-span-2">
            <label htmlFor={`${formId}-about_text`} className="block text-[11px] font-bold mb-1.5 text-neutral-500 uppercase tracking-wide">상세 소개 (About Text)</label>
            <textarea id={`${formId}-about_text`} name="about_text" value={fields.about_text} onChange={updateField} rows={4} className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm resize-none" placeholder="방문자에게 자신을 소개하는 문구를 적어주세요."></textarea>
          </div>
          <div className="md:col-span-2">
            <label htmlFor={`${formId}-contact_email`} className="block text-[11px] font-bold mb-1.5 text-neutral-500 uppercase tracking-wide">공식 연락처 (Contact Email)</label>
            <input id={`${formId}-contact_email`} name="contact_email" value={fields.contact_email} onChange={updateField} type="email" placeholder="example@email.com" className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm" />
          </div>
        </div>
      </section>

      {/* Section: Layout Template */}
      <section>
        <div className="border-b border-neutral-100 pb-3 mb-5 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <h2 className="text-lg font-bold">레이아웃 템플릿 (Layout Template)</h2>
          <p className="text-xs text-neutral-500 font-medium">
            바꿔도 작품·섹션·설정은 그대로입니다. 언제든 되돌릴 수 있어요.
          </p>
        </div>
        <TemplatePicker value={template} savedValue={savedTemplate} onChange={setTemplate} />
      </section>

      {/* Section: Page Theme */}
      <section>
        <h2 className="text-lg font-bold border-b border-neutral-100 pb-3 mb-5">테마 설정 (Theme Settings)</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label htmlFor={`${formId}-theme_bg_color`} className="block text-[11px] font-bold mb-1.5 text-neutral-500 uppercase tracking-wide">배경 색상 (Background Color)</label>
            <div className="flex items-center gap-4">
              <input type="color" id={`${formId}-theme_bg_color`} name="theme_bg_color" value={fields.theme_bg_color} onChange={updateField} className="w-10 h-10 rounded cursor-pointer border border-neutral-200 p-0" title="배경 색상" />
              <span className="text-xs text-neutral-500">배너 이미지 아래 메인 배경 색상입니다.<br />기본값은 #222222 입니다.</span>
            </div>
          </div>
          <div>
            <label htmlFor={`${formId}-theme_bg_effect`} className="block text-[11px] font-bold mb-1.5 text-neutral-500 uppercase tracking-wide">배경 애니메이션 효과 (Background Effect)</label>
            <select id={`${formId}-theme_bg_effect`} name="theme_bg_effect" value={fields.theme_bg_effect} onChange={updateField} className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm">
              <optgroup label="최적화 버전 (가벼움)">
                <option value="none">사용 안 함 (None)</option>
                <option value="floating_blocks">반투명 블록 떠오르기 (Floating Blocks)</option>
                <option value="retro_grid">레트로 3D 모눈종이 (Retro Grid)</option>
                <option value="moving_grid">은은한 모눈종이 (Moving Grid)</option>
                <option value="css_stars">반짝이는 별빛 (Twinkling Stars)</option>
                <option value="aurora">오로라 그라데이션 (Aurora Glow)</option>
              </optgroup>
              <optgroup label="고사양 버전 (화려함)">
                <option value="flickering_grid">🔥 깜빡이는 픽셀 그리드 (Flickering Grid)</option>
                <option value="shooting_stars">🔥 떨어지는 별똥별 (Shooting Stars)</option>
                <option value="wavy_waves">🔥 일렁이는 3D 파동 (Wavy Background)</option>
                <option value="particle_network">🔥 파티클 네트워크 (Particle Network)</option>
                <option value="gravity_stars">🔥 인터랙티브 별빛 (Gravity Stars)</option>
                <option value="fireworks">🔥 불꽃놀이 (Fireworks)</option>
              </optgroup>
              <optgroup label="Animate UI 버전 (고급형)">
                <option value="animate_bubble">✨ 다이나믹 버블 (Bubble)</option>
                <option value="animate_fireworks">✨ 불꽃축제 (Fireworks)</option>
                <option value="animate_gradient">✨ 오로라 그라데이션 (Gradient)</option>
                <option value="animate_gravity_stars">✨ 입체 별자리 (Gravity Stars)</option>
                <option value="animate_hexagon">✨ 육각 패턴 (Hexagon)</option>
                <option value="animate_stars">✨ 밤하늘 (Stars)</option>
              </optgroup>
            </select>
          </div>
        </div>
      </section>

      {/* Section: Interaction Effects (#9) */}
      <section>
        <h2 className="text-lg font-bold border-b border-neutral-100 pb-3 mb-5">인터랙션 효과 (Interaction Effects)</h2>
        <p className="text-xs text-neutral-500 mb-4 font-medium">방문자가 내 포트폴리오를 둘러볼 때 적용되는 마우스/스크롤 인터랙션을 켜고 끌 수 있습니다.</p>
        <div className="space-y-3">
          {/* Custom Cursor */}
          <div className="flex items-center justify-between gap-4 p-3 border border-neutral-200 rounded-lg bg-white shadow-sm">
            <div>
              <div id={`${formId}-cursor-label`} className="text-sm font-bold text-neutral-800">커스텀 마우스 커서</div>
              <div className="text-[11px] text-neutral-500 mt-0.5 leading-relaxed">마우스를 따라다니는 미니멀한 포인터 효과입니다. 모바일·터치 기기나 모션 최소화 설정에서는 자동으로 비활성화됩니다.</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-labelledby={`${formId}-cursor-label`}
              aria-checked={cursorOn}
              onClick={() => setSnsValue('custom_cursor', !cursorOn)}
              className={styles.switchControl}
            >
              <span aria-hidden="true" className={styles.switchTrack} data-checked={cursorOn}><span /></span>
            </button>
          </div>
          {/* Custom Scrollbar */}
          <div className="flex items-center justify-between gap-4 p-3 border border-neutral-200 rounded-lg bg-white shadow-sm">
            <div>
              <div id={`${formId}-scrollbar-label`} className="text-sm font-bold text-neutral-800">커스텀 스크롤바</div>
              <div className="text-[11px] text-neutral-500 mt-0.5 leading-relaxed">기본 브라우저 스크롤바 대신 얇고 둥근 스크롤바를 사용합니다.</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-labelledby={`${formId}-scrollbar-label`}
              aria-checked={scrollbarOn}
              onClick={() => setSnsValue('custom_scrollbar', !scrollbarOn)}
              className={styles.switchControl}
            >
              <span aria-hidden="true" className={styles.switchTrack} data-checked={scrollbarOn}><span /></span>
            </button>
          </div>
        </div>
      </section>

      {/* Section: Footer Info */}
      <section>
        <h2 className="text-lg font-bold border-b border-neutral-100 pb-3 mb-5">푸터 대형 텍스트 설정</h2>
        <p className="text-xs text-neutral-500 mb-4 font-medium">포트폴리오 최하단에 표시되는 대형 배경 텍스트를 수정할 수 있습니다.</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label htmlFor={`${formId}-footer_title`} className="block text-[11px] font-bold mb-1.5 text-neutral-500 uppercase tracking-wide">푸터 제목 (Footer Title)</label>
            <input id={`${formId}-footer_title`} name="footer_title" value={fields.footer_title} onChange={updateField} placeholder="BLOCK CANVAS" className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm" />
          </div>
          <div>
            <label htmlFor={`${formId}-footer_subtitle`} className="block text-[11px] font-bold mb-1.5 text-neutral-500 uppercase tracking-wide">푸터 부제목 (Footer Subtitle)</label>
            <input id={`${formId}-footer_subtitle`} name="footer_subtitle" value={fields.footer_subtitle} onChange={updateField} placeholder="CREATOR" className="w-full border border-neutral-200 p-3 rounded-lg bg-neutral-50 focus:bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-sm" />
          </div>
        </div>
      </section>

      {/* Section: Peer Recommendations */}
      <section className="bg-neutral-50/50 p-5 rounded-xl border border-neutral-200">
        <h2 className="text-lg font-bold border-b border-neutral-100 pb-3 mb-4 flex flex-wrap gap-2 items-center justify-between">
          <span>🤝 추천 동료 크리에이터 설정</span>
          <span className="text-xs bg-black text-white px-2 py-0.5 rounded font-mono">Recommendations</span>
        </h2>
        <p className="text-xs text-neutral-500 mb-4 font-medium">
          내 포트폴리오 메인 프로필 하단에 표시할 동료 크리에이터를 추천할 수 있습니다.
        </p>

        {/* Selected Creators list */}
        <div className="mb-5">
          <label className="block text-[11px] font-bold mb-2 text-neutral-400 uppercase tracking-wider">내가 추천한 동료 목록</label>
          {recommendedCreators.length === 0 ? (
            <div className="text-xs text-neutral-400 italic p-3 border border-dashed border-neutral-200 rounded-lg bg-white/40 text-center">
              아직 추천한 동료가 없습니다. 아래에서 대상을 선택하거나 검색하여 추가해보세요.
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {recommendedCreators.map(username => {
                const creator = allCreators.find((c) => c.creator_name === username) || {
                  creator_name: username,
                  display_name: username,
                  avatar_url: ''
                }
                return (
                  <div key={username} className={styles.recommendedChip}>
                    <div className="relative w-5 h-5 rounded-full overflow-hidden bg-neutral-200 flex-shrink-0">
                      <Image unoptimized width={20} height={20} src={creator.avatar_url || '/default_avatar.png'} alt="" className="object-cover w-full h-full" />
                    </div>
                    <div className="flex min-w-0 flex-col text-left">
                      <span className="text-xs font-bold text-neutral-800 leading-tight truncate">{creator.display_name || creator.creator_name}</span>
                      <span className="text-[10px] text-neutral-500 font-mono truncate">@{creator.creator_name}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeRecommendedCreator(username)}
                      className={styles.recommendationRemove}
                      aria-label={`${creator.display_name || creator.creator_name} 추천 취소`}
                      title="추천 취소"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Creator Search & Suggest */}
        <div className="space-y-4">
          <div>
            <label htmlFor={`${formId}-peer-search`} className="block text-[11px] font-bold mb-2 text-neutral-500 uppercase tracking-wider">동료 크리에이터 검색</label>
            <input
              id={`${formId}-peer-search`}
              type="text"
              placeholder="크리에이터 이름 또는 핸들 검색..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full border border-neutral-200 p-3 rounded-lg bg-white focus:outline-none focus:border-black focus:ring-1 focus:ring-black transition-all font-medium text-xs shadow-sm"
            />
          </div>

          {/* Inline Peer Candidates Grid */}
          <div>
            <label className="block text-[11px] font-bold mb-2.5 text-neutral-400 uppercase tracking-wider">추천 후보 리스트</label>
            {peerCandidates.length === 0 ? (
              <div className="text-xs text-neutral-400 italic p-5 border border-dashed border-neutral-200 rounded-xl bg-white/40 text-center">
                {searchQuery ? '검색 결과와 일치하는 크리에이터가 없습니다.' : '추천할 수 있는 다른 크리에이터가 없습니다.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {peerCandidates.map((creator) => (
                  <button
                    key={creator.creator_name}
                    type="button"
                    onClick={() => addRecommendedCreator(creator.creator_name)}
                    aria-label={`${creator.display_name || creator.creator_name} (@${creator.creator_name}) 추천하기`}
                    className={styles.recommendationCard}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span className="relative w-8 h-8 rounded-full overflow-hidden bg-neutral-100 border border-neutral-200 flex-shrink-0">
                        <Image unoptimized width={32} height={32}
                          src={creator.avatar_url || '/default_avatar.png'}
                          alt=""
                          className="object-cover w-full h-full"
                        />
                      </span>
                      <span className="min-w-0 text-left">
                        <span className="block text-xs font-bold truncate leading-snug">
                          {creator.display_name || creator.creator_name}
                        </span>
                        <span className="block text-[10px] text-neutral-500 font-mono truncate">
                          @{creator.creator_name}
                        </span>
                      </span>
                    </span>
                    <span className={styles.recommendationAction} aria-hidden="true"><Plus size={14} />추천</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Section: SNS Links & Visibility */}
      <section>
        <div className="border-b border-neutral-100 pb-3 mb-5 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <h2 className="text-lg font-bold">SNS 및 외부 링크 연결</h2>
          <p className="text-xs text-neutral-500 font-medium">우측의 체크박스를 해제하면 포트폴리오에서 임시로 숨길 수 있습니다.</p>
        </div>

        <div className="space-y-3">
          {/* Discord */}
          <div className={styles.snsRow}>
            <div className={styles.snsField}>
              <label htmlFor={`${formId}-discord-contact`} className={styles.snsLabel}>Discord 연락처 (표시용)</label>
              <input
                id={`${formId}-discord-contact`}
                value={snsSettings.discordHandle || ''}
                onChange={(e) => setSnsSettings(prev => ({ ...prev, discordHandle: e.target.value }))}
                placeholder="디스코드 아이디 (ex: tryangle)"
                className={styles.snsInput}
              />
            </div>
            <label className={styles.visibilityControl}>
              <input type="checkbox" aria-label="Discord 연락처 노출" checked={snsSettings.discord === true} onChange={() => toggleSns('discord')} />
              <span>{snsSettings.discord === true ? '노출 중' : '숨김'}</span>
            </label>
          </div>

          {/* YouTube */}
          <div className={styles.snsRow}>
            <div className={styles.snsField}>
              <label htmlFor={`${formId}-youtube-url`} className={styles.snsLabel}>YouTube 채널 URL</label>
              <input id={`${formId}-youtube-url`} name="youtube_url" value={fields.youtube_url} onChange={updateField} type="text" placeholder="https://youtube.com/@..." className={styles.snsInput} />
            </div>
            <label className={styles.visibilityControl}>
              <input type="checkbox" aria-label="YouTube 채널 노출" checked={snsSettings.youtube === true} onChange={() => toggleSns('youtube')} />
              <span>{snsSettings.youtube === true ? '노출 중' : '숨김'}</span>
            </label>
          </div>

          {/* Twitter (X) */}
          <div className={styles.snsRow}>
            <div className={styles.snsField}>
              <label htmlFor={`${formId}-twitter-url`} className={styles.snsLabel}>X (Twitter) URL</label>
              <input id={`${formId}-twitter-url`} name="twitter_url" value={fields.twitter_url} onChange={updateField} type="text" placeholder="https://x.com/..." className={styles.snsInput} />
            </div>
            <label className={styles.visibilityControl}>
              <input type="checkbox" aria-label="X (Twitter) 링크 노출" checked={snsSettings.twitter === true} onChange={() => toggleSns('twitter')} />
              <span>{snsSettings.twitter === true ? '노출 중' : '숨김'}</span>
            </label>
          </div>

          {/* Instagram */}
          <div className={styles.snsRow}>
            <div className={styles.snsField}>
              <label htmlFor={`${formId}-instagram-url`} className={styles.snsLabel}>Instagram URL</label>
              <input id={`${formId}-instagram-url`} name="instagram_url" value={fields.instagram_url} onChange={updateField} type="text" placeholder="https://instagram.com/..." className={styles.snsInput} />
            </div>
            <label className={styles.visibilityControl}>
              <input type="checkbox" aria-label="Instagram 링크 노출" checked={snsSettings.instagram === true} onChange={() => toggleSns('instagram')} />
              <span>{snsSettings.instagram === true ? '노출 중' : '숨김'}</span>
            </label>
          </div>

          {/* Patreon */}
          <div className={styles.snsRow}>
            <div className={styles.snsField}>
              <label htmlFor={`${formId}-patreon-url`} className={styles.snsLabel}>Patreon URL</label>
              <input id={`${formId}-patreon-url`} name="patreon_url" value={fields.patreon_url} onChange={updateField} type="text" placeholder="https://patreon.com/..." className={styles.snsInput} />
            </div>
            <label className={styles.visibilityControl}>
              <input type="checkbox" aria-label="Patreon 링크 노출" checked={snsSettings.patreon === true} onChange={() => toggleSns('patreon')} />
              <span>{snsSettings.patreon === true ? '노출 중' : '숨김'}</span>
            </label>
          </div>

        </div>
      </section>

      {(hasChanges || isLoading || successMsg) && createPortal(
        <div className={styles.saveDock}>
          {hasChanges || isLoading ? (
            <>
              {errorMsg && <p role="alert" className={styles.errorText}>{errorMsg}</p>}
              <p role="status" className={styles.statusText}>
                {isLoading ? '변경사항을 저장하고 있습니다.' : '저장하지 않은 변경사항이 있습니다.'}
              </p>
              <button type="submit" form={formId} disabled={isLoading} className={styles.saveButton}>
                {isLoading ? <Loader2 size={17} aria-hidden="true" className={styles.spinner} /> : <Save size={17} aria-hidden="true" />}
                {isLoading ? '저장 중…' : '변경사항 저장하기'}
              </button>
            </>
          ) : (
            <p role="status" className={styles.successMessage}><Check size={17} aria-hidden="true" />{successMsg}</p>
          )}
        </div>, document.body,
      )}
    </form>
  )
}
