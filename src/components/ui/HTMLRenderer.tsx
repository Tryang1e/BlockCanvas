'use client';

import React, { useState } from 'react';
import parse, { attributesToProps, domToReact, Element, type DOMNode, type HTMLReactParserOptions } from 'html-react-parser';
import { sanitizeRichHtml } from '@/lib/sanitize-html';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronDown } from 'lucide-react';
import { 
  TypingText, 
  SplittingText, 
  SlidingText, 
  ShimmeringText, 
  RollingText, 
  TextRotate, 
  HighlightText, 
  TextMorph, 
  GradientText,
  ScrambleText,
  WaveText,
  NeonText,
  DefaultButton,
  FlipButton,
  RippleButton,
  LiquidButton,
  GlowButton,
  ShineButton
} from '@/components/ui/animate-ui';
import { PreviewLinkCard } from '@/components/ui/preview-link-card';
import MarqueeBlock from '@/components/ui/MarqueeBlock';
import Lightbox from '@/components/ui/Lightbox';
import ImageSliderView from '@/components/ui/ImageSliderView';

// HTMLRenderer 내부 전용 고품격 아코디언 컴포넌트
function FaqAccordion({ 
  question, 
  answer, 
  styles = {} 
}: { 
  question: string, 
  answer: string, 
  styles?: Record<string, string> 
}) {
  const [isOpen, setIsOpen] = useState(false)
  const cleanQuestion = (question || '').replace(/^Q\s*\.\s*/i, '').replace(/^Q\s+/i, '');

  const qFont = styles['q-font'] || 'inherit'
  const qSize = styles['q-size'] || '15px'
  const qColor = styles['q-color'] || ''
  const qBold = styles['q-bold'] === 'true'
  const qItalic = styles['q-italic'] === 'true'

  const aFont = styles['a-font'] || 'inherit'
  const aSize = styles['a-size'] || '14px'
  const aColor = styles['a-color'] || ''
  const aBold = styles['a-bold'] === 'true'
  const aItalic = styles['a-italic'] === 'true'

  const borderStyle = styles['border-style'] || 'minimal'
  const hoverBg = styles['hover-bg'] || 'tint'

  let wrapperClass = "transition-all duration-300 select-none group/faq relative overflow-hidden "
  let decorationLeftBar = null
  let listDotIndicator = null

  if (borderStyle === 'glass') {
    wrapperClass += "bg-gradient-to-br from-white/95 to-white/40 dark:from-neutral-900/95 dark:to-neutral-900/40 backdrop-blur-md border border-white/80 dark:border-neutral-800/80 shadow-[0_8px_32px_rgba(0,0,0,0.03),inset_0_1px_1px_rgba(255,255,255,0.7)] dark:shadow-[0_8px_32px_rgba(0,0,0,0.2)] rounded-2xl px-6 py-5 my-4 hover:border-blue-500/30 dark:hover:border-blue-400/30 transform hover:-translate-y-0.5 "
  } else if (borderStyle === 'solid') {
    // 죽은 Tailwind 클래스 교정(neutral-250·py-4.5는 미존재) — 에디터 NodeView와 동일 값으로 WYSIWYG 유지
    wrapperClass += "border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950/40 rounded-xl pl-6 pr-5 py-[18px] my-3 "
    decorationLeftBar = (
      <div className="absolute left-0 top-0 bottom-0 w-[5px] bg-blue-600 dark:bg-blue-500" />
    )
  } else {
    wrapperClass += "border-b border-neutral-200/80 dark:border-neutral-800/60 py-5 "
    listDotIndicator = (
      <span className="w-1.5 h-1.5 rounded-full bg-blue-600 dark:bg-blue-400 mr-2.5 shrink-0 transition-transform duration-300 group-hover/faq:scale-125" />
    )
  }

  if (hoverBg === 'tint' && borderStyle !== 'glass') {
    wrapperClass += "hover:bg-blue-50/20 dark:hover:bg-blue-950/5 rounded-lg px-2.5 -mx-2.5 "
  }

  const questionStyle: React.CSSProperties = {
    fontFamily: qFont !== 'inherit' ? qFont : undefined,
    fontSize: qSize,
    color: qColor || undefined,
    fontWeight: qBold ? 'bold' : 'normal',
    fontStyle: qItalic ? 'italic' : 'normal',
  }

  const answerStyle: React.CSSProperties = {
    fontFamily: aFont !== 'inherit' ? aFont : undefined,
    fontSize: aSize,
    color: aColor || undefined,
    fontWeight: aBold ? 'bold' : 'normal',
    fontStyle: aItalic ? 'italic' : 'normal',
  }

  return (
    <div className={wrapperClass}>
      {decorationLeftBar}
      <div 
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center justify-between cursor-pointer text-neutral-900 dark:text-neutral-100 pr-1 gap-6 hover:opacity-85 transition-opacity"
      >
        <div className="flex items-center select-text">
          {listDotIndicator}
          <span 
            style={questionStyle}
            className="tracking-tight leading-relaxed font-semibold"
          >
            {cleanQuestion || '질문이 비어있습니다.'}
          </span>
        </div>
        <ChevronDown 
          size={16} 
          strokeWidth={2.5}
          className={`text-neutral-450 dark:text-neutral-550 transition-all duration-300 shrink-0 ${
            isOpen ? 'rotate-180 text-blue-600 dark:text-blue-450 scale-105' : 'group-hover/faq:text-neutral-700 dark:group-hover/faq:text-neutral-300'
          }`}
        />
      </div>
      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{
              height: 'auto',
              opacity: 1,
            }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
            style={{
              overflow: 'hidden',
            }}
          >
            <p 
              style={answerStyle}
              className="leading-relaxed whitespace-pre-wrap mt-3.5 pr-2 text-left select-text"
            >
              {answer}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

interface HTMLRendererProps {
  html: string;
}

export default function HTMLRenderer({ html }: HTMLRendererProps) {
  const cleanHtml = sanitizeRichHtml(html || '<p></p>', [
    'data-animated-group', 'data-texts', 'data-text-size', 'data-is-bold', 'data-is-italic', 'data-font-family', 'data-align',
    'data-button-link', 'data-style', 'data-bg-color', 'data-text', 'data-text-color', 'data-button-width', 'data-button-height',
    'data-type', 'data-question', 'data-answer', 'data-q-font', 'data-q-size', 'data-q-color', 'data-q-bold', 'data-q-italic',
    'data-a-font', 'data-a-size', 'data-a-color', 'data-a-bold', 'data-a-italic', 'data-border-style', 'data-hover-bg',
    'data-items', 'data-speed', 'data-reverse', 'data-variant',
    'data-images', 'data-height', 'data-autoplay'
  ]);

  // 본문 내 인라인 이미지를 클릭하면 라이트박스로 크게 볼 수 있게 한다(이미지 그리드와 동일 경험).
  const [lightbox, setLightbox] = useState<{ images: string[]; index: number } | null>(null);
  // 등장 순서대로 이미지 src를 모아 라이트박스 좌우 이동에 사용
  const allImages = Array.from(cleanHtml.matchAll(/<img\b[^>]*?\bsrc=["']([^"']+)["']/gi)).map((m) => m[1]);

  const options: HTMLReactParserOptions = {
    replace: (domNode: DOMNode) => {
      if (domNode instanceof Element && domNode.attribs && domNode.attribs['data-type'] === 'faq-block') {
        const question = domNode.attribs['data-question'] || '';
        const answer = domNode.attribs['data-answer'] || '';
        
        const styles: Record<string, string> = {
          'q-font': domNode.attribs['data-q-font'] || 'inherit',
          'q-size': domNode.attribs['data-q-size'] || '15px',
          'q-color': domNode.attribs['data-q-color'] || '',
          'q-bold': domNode.attribs['data-q-bold'] || 'true',
          'q-italic': domNode.attribs['data-q-italic'] || 'false',
          'a-font': domNode.attribs['data-a-font'] || 'inherit',
          'a-size': domNode.attribs['data-a-size'] || '14px',
          'a-color': domNode.attribs['data-a-color'] || '',
          'a-bold': domNode.attribs['data-a-bold'] || 'false',
          'a-italic': domNode.attribs['data-a-italic'] || 'false',
          'border-style': domNode.attribs['data-border-style'] || 'minimal',
          'hover-bg': domNode.attribs['data-hover-bg'] || 'tint'
        };

        return <FaqAccordion question={question} answer={answer} styles={styles} />;
      }

      if (domNode instanceof Element && domNode.attribs && domNode.attribs['data-type'] === 'image-slider') {
        let sliderImages: string[] = [];
        try {
          const parsed = JSON.parse(domNode.attribs['data-images'] || '[]');
          if (Array.isArray(parsed)) sliderImages = parsed.filter((s: unknown): s is string => typeof s === 'string' && s.length > 0);
        } catch {
          // ignore parsing error
        }
        if (sliderImages.length === 0) return <></>;
        const sliderHeight = parseInt(domNode.attribs['data-height'] || '560', 10) || 560;
        const sliderAutoplay = parseInt(domNode.attribs['data-autoplay'] || '0', 10) || 0;
        return (
          <div className="my-6 block">
            <ImageSliderView
              images={sliderImages}
              height={sliderHeight}
              autoplaySeconds={sliderAutoplay}
              onImageClick={(i) => setLightbox({ images: sliderImages, index: i })}
            />
          </div>
        );
      }

      if (domNode instanceof Element && domNode.attribs && domNode.attribs['data-type'] === 'marquee') {
        let items: string[] = [];
        try {
          items = JSON.parse(domNode.attribs['data-items'] || '[]');
        } catch {
          // ignore parsing error
        }
        const speed = parseInt(domNode.attribs['data-speed'] || '25', 10) || 25;
        const reverse = domNode.attribs['data-reverse'] === 'true';
        const textSize = domNode.attribs['data-text-size'] || '1.25rem';
        const isBold = domNode.attribs['data-is-bold'] !== 'false';
        const fontFamily = domNode.attribs['data-font-family'] || 'inherit';
        const textColor = domNode.attribs['data-text-color'] || '';
        const variant = domNode.attribs['data-variant'] === 'pill' ? 'pill' : 'plain';

        return (
          <div className="my-4 block">
            <MarqueeBlock
              items={items}
              speed={speed}
              reverse={reverse}
              textSize={textSize}
              isBold={isBold}
              fontFamily={fontFamily}
              textColor={textColor}
              variant={variant}
            />
          </div>
        );
      }

      if (domNode instanceof Element && domNode.attribs && domNode.attribs['data-animated-group']) {
        const animationType = domNode.attribs['data-animated-group'];
        const textsRaw = domNode.attribs['data-texts'];
        const textSize = domNode.attribs['data-text-size'] || '1.25rem';
        const isBold = domNode.attribs['data-is-bold'] !== 'false';
        const isItalic = domNode.attribs['data-is-italic'] === 'true';
        const fontFamily = domNode.attribs['data-font-family'] || 'inherit';
        const align = domNode.attribs['data-align'] || 'center';
        const alignClass = align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center';

        let parsedTexts = [''];
        try {
          if (textsRaw) parsedTexts = JSON.parse(textsRaw);
        } catch {
          // ignore parsing error
        }

        const appliedClass = `${isBold ? 'font-bold' : ''} ${isItalic ? 'italic' : ''} whitespace-pre-wrap break-words max-w-full inline-block`;
        
        const renderProps = {
          className: appliedClass,
          style: {
            fontFamily: fontFamily !== 'inherit' ? fontFamily : undefined,
            fontSize: textSize,
            fontWeight: isBold ? 'bold' : 'normal',
            fontStyle: isItalic ? 'italic' : 'normal',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            maxWidth: '100%'
          } as React.CSSProperties
        };

        const renderComponent = () => {
          switch (animationType) {
            case 'typing': return <TypingText text={parsedTexts[0]} />;
            case 'splitting': return <SplittingText text={parsedTexts[0]} />;
            case 'sliding': return <SlidingText text={parsedTexts[0]} />;
            case 'shimmering': return <ShimmeringText text={parsedTexts[0]} />;
            case 'rolling': return <RollingText text={parsedTexts[0]} />;
            case 'rotating': return <TextRotate texts={parsedTexts} className={`w-full ${alignClass} min-w-[120px]`} />;
            case 'highlight': return <HighlightText text={parsedTexts[0]} />;
            case 'morphing': return <TextMorph texts={parsedTexts} className={`w-full ${alignClass}`} />;
            case 'gradient': return <GradientText text={parsedTexts[0]} />;
            case 'scramble': return <ScrambleText text={parsedTexts[0]} />;
            case 'wave': return <WaveText text={parsedTexts[0]} />;
            case 'neon': return <NeonText text={parsedTexts[0]} />;
            default: return <TypingText text={parsedTexts[0]} />;
          }
        };

        return (
          <div className={`my-4 block ${alignClass}`}>
            <span {...renderProps}>
              {renderComponent()}
            </span>
          </div>
        );
      }
      
      if (domNode instanceof Element && domNode.name === 'div' && domNode.attribs && domNode.attribs['data-button-link'] !== undefined) {
        const buttonStyle = domNode.attribs['data-style'] || 'default';
        const bgColor = domNode.attribs['data-bg-color'] || '#171717';
        const textColor = domNode.attribs['data-text-color'] || '#ffffff';
        const buttonWidth = domNode.attribs['data-button-width'] || '';
        const buttonHeight = domNode.attribs['data-button-height'] || '';
        const textSize = domNode.attribs['data-text-size'] || '14';
        const fontFamily = domNode.attribs['data-font-family'] || '';
        const isBold = domNode.attribs['data-is-bold'] === 'true';
        const isItalic = domNode.attribs['data-is-italic'] === 'true';
        const text = domNode.attribs['data-text'] || '버튼';
        const align = domNode.attribs['data-align'] || 'center';
        
        const alignClass = align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center';
        const aTag = domNode.children?.find(c => c instanceof Element && c.name === 'a') as Element | undefined;
        const href = aTag?.attribs?.href || '#';

        const styleObj: React.CSSProperties = { backgroundColor: bgColor, color: textColor, fontSize: `${textSize}px` };
        if (buttonWidth) styleObj.width = `${buttonWidth}px`;
        if (buttonHeight) styleObj.height = `${buttonHeight}px`;
        if (fontFamily) styleObj.fontFamily = fontFamily;
        if (isBold) styleObj.fontWeight = 'bold';
        if (isItalic) styleObj.fontStyle = 'italic';

        const renderComponent = () => {
          let btn;
          switch (buttonStyle) {
            case 'flip': btn = <FlipButton href={href} style={styleObj}>{text}</FlipButton>; break;
            case 'ripple': btn = <RippleButton href={href} style={styleObj}>{text}</RippleButton>; break;
            case 'liquid': btn = <LiquidButton href={href} style={styleObj}>{text}</LiquidButton>; break;
            case 'glow': btn = <GlowButton href={href} style={styleObj}>{text}</GlowButton>; break;
            case 'shine': btn = <ShineButton href={href} style={styleObj}>{text}</ShineButton>; break;
            default: btn = <DefaultButton href={href} style={styleObj}>{text}</DefaultButton>; break;
          }
          
          if (href && href.startsWith('http')) {
            return (
              <PreviewLinkCard href={href} asChild>
                {btn}
              </PreviewLinkCard>
            );
          }
          return btn;
        }

        return (
          <div className={`my-4 block ${alignClass}`}>
            {renderComponent()}
          </div>
        );
      }
      if (domNode instanceof Element && domNode.name === 'img' && domNode.attribs?.src) {
        // 링크로 감싼 이미지는 링크 동작을 우선하여 라이트박스에서 제외
        if (domNode.parent instanceof Element && domNode.parent.name === 'a') return undefined;
        const src = domNode.attribs.src;
        const props = attributesToProps(domNode.attribs);
        const idx = Math.max(0, allImages.indexOf(src));
        return (
          // Stored rich HTML may specify intrinsic dimensions and responsive srcsets;
          // preserve those attributes instead of imposing Next Image sizing.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            {...props}
            alt={domNode.attribs.alt || ''}
            onClick={() => setLightbox({ images: allImages.length ? allImages : [src], index: idx })}
            className={`${props.className ? props.className + ' ' : ''}cursor-zoom-in`}
          />
        );
      }
      if (domNode instanceof Element && domNode.name === 'a') {
        const href = domNode.attribs?.href;
        if (href && href.startsWith('http')) {
          const props = attributesToProps(domNode.attribs);
          return (
            <PreviewLinkCard href={href} asChild>
              <a {...props} target="_blank" rel="noopener noreferrer">
                {domToReact(domNode.children.filter((child): child is DOMNode => child.type !== 'root' && child.type !== 'cdata'), options)}
              </a>
            </PreviewLinkCard>
          );
        }
      }
    }
  };

  return (
    <>
      {parse(cleanHtml, options)}
      <Lightbox
        open={!!lightbox}
        images={lightbox?.images || []}
        index={lightbox?.index || 0}
        onClose={() => setLightbox(null)}
        onIndexChange={(i) => setLightbox((lb) => (lb ? { ...lb, index: i } : lb))}
      />
    </>
  );
}
