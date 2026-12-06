'use client';

import { measurementChoice } from '@/src/lib/measurement-consent';

const DEFAULT_META_PIXEL_ID = '2531880573994524';
const META_PIXEL_SCRIPT_ID = 'monitoria-meta-pixel';
const META_STORAGE_PREFIX = 'monitoria_meta_ads:';

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue?: unknown[];
  loaded?: boolean;
  version?: string;
};

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
    __monitoriaMetaPixelId?: string;
  }
}

const measuredEvents = new Set<string>();
let pageViewSent = false;
let lastPageViewPath = '';

function configuredPixelId() {
  return process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim() || DEFAULT_META_PIXEL_ID;
}

function analyticsConsentGranted() {
  if (typeof window === 'undefined') return false;
  return measurementChoice() === 'granted';
}

function ensureFbq() {
  if (typeof window === 'undefined') return null;
  if (window.fbq) return window.fbq;

  const fbq = function (...args: unknown[]) {
    if (fbq.callMethod) fbq.callMethod(...args);
    else (fbq.queue ||= []).push(args);
  } as Fbq;

  fbq.queue = [];
  fbq.loaded = true;
  fbq.version = '2.0';
  window.fbq = fbq;
  window._fbq = fbq;
  return fbq;
}

function loadMetaScript() {
  if (typeof document === 'undefined') return false;
  if (document.getElementById(META_PIXEL_SCRIPT_ID)) return true;

  const script = document.createElement('script');
  script.id = META_PIXEL_SCRIPT_ID;
  script.async = true;
  script.src = 'https://connect.facebook.net/en_US/fbevents.js';
  const firstScript = document.getElementsByTagName('script')[0];
  if (firstScript?.parentNode) firstScript.parentNode.insertBefore(script, firstScript);
  else document.head.appendChild(script);
  return true;
}

/**
 * Inicializa o Meta Pixel apenas após consentimento de medição.
 * Nenhum dado de identificação é enviado por correspondência avançada aqui.
 */
export function initializeMetaAdsPixel() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (!analyticsConsentGranted()) return false;
  const host = window.location.hostname.toLowerCase();
  if (!['monitoria.cam', 'www.monitoria.cam', 'vip.monitoria.cam'].includes(host)) return false;
  if (host === 'vip.monitoria.cam' && window.location.pathname !== '/' && window.location.pathname !== '/vip/landing') return false;

  const pixelId = configuredPixelId();
  if (!pixelId) return false;

  const fbq = ensureFbq();
  if (!fbq) return false;

  if (window.__monitoriaMetaPixelId !== pixelId) {
    fbq('init', pixelId);
    window.__monitoriaMetaPixelId = pixelId;
  }

  loadMetaScript();

  if (!pageViewSent) {
    fbq('track', 'PageView');
    pageViewSent = true;
    lastPageViewPath = window.location.pathname;
  }

  return true;
}

/**
 * O Meta Pixel não é carregado enquanto o consentimento estiver negado.
 * Ao aceitar, inicializa imediatamente e registra PageView na página atual.
 */
export function applyMetaAdsConsent(granted: boolean) {
  if (!granted) {
    if (typeof window !== 'undefined') window.fbq?.('consent', 'revoke');
    return true;
  }
  if (typeof window !== 'undefined') window.fbq?.('consent', 'grant');
  return initializeMetaAdsPixel();
}

function measureOnce(eventKey: string, eventName: string, params?: Record<string, unknown>, eventId?: string) {
  if (!analyticsConsentGranted() || !initializeMetaAdsPixel()) return false;

  const storageKey = `${META_STORAGE_PREFIX}${eventKey}`;
  if (measuredEvents.has(eventKey)) return false;

  try {
    if (localStorage.getItem(storageKey) === '1') return false;
  } catch {
    // Deduplicação em memória continua ativa se o storage estiver indisponível.
  }

  const fbq = ensureFbq();
  if (!fbq) return false;

  measuredEvents.add(eventKey);
  fbq('track', eventName, params || {}, ...(eventId ? [{ eventID: eventId }] : []));

  try {
    localStorage.setItem(storageKey, '1');
  } catch {
    // Nada a fazer.
  }

  return true;
}

export function measureMetaAdsTrialStartedOnce(trialId?: string) {
  const id = trialId && /^[0-9a-f-]{36}$/i.test(trialId)
    ? `trial:${trialId}:StartTrial` : undefined;
  return measureOnce(id || 'trial_started:self_service_24h', 'StartTrial', {
    content_name: 'MonitorIA - teste gratis 24h',
    content_category: 'monitoria',
  }, id);
}

/**
 * Cadastro concluído (conta + empresa + local criados). Acontece ANTES de
 * instalar o agente e conectar a câmera, então tem volume suficiente para a
 * Meta aprender. É o evento recomendado para otimizar a campanha.
 */
export function measureMetaAdsCompleteRegistrationOnce(organizationId?: string) {
  const id = organizationId && /^[0-9a-f-]{36}$/i.test(organizationId)
    ? `organization:${organizationId}:CompleteRegistration` : undefined;
  return measureOnce(id || 'signup:completed', 'CompleteRegistration', {
    content_name: 'MonitorIA - cadastro',
    content_category: 'monitoria',
    status: true,
  }, id);
}

export function measureMetaAdsBeginCheckoutOnce(invoiceId: string, value?: number | null) {
  return measureOnce(`checkout:${invoiceId}`, 'InitiateCheckout', {
    content_name: 'MonitorIA',
    content_category: 'monitoria',
    currency: 'BRL',
    value: value ?? undefined,
  }, `invoice:${invoiceId}:InitiateCheckout`);
}

export function measureMetaAdsPurchaseOnce(invoiceId: string, value?: number | null) {
  return measureOnce(`purchase:${invoiceId}`, 'Purchase', {
    content_name: 'MonitorIA',
    content_category: 'monitoria',
    currency: 'BRL',
    value: value ?? undefined,
  }, `invoice:${invoiceId}:Purchase`);
}

/** Lead de pré-qualificação: apenas depois da gravação confirmada no servidor. */
export function measureMetaAdsLeadOnce(leadId:string){
 return measureOnce("qualification:"+leadId,"Lead",{
  content_name:"MonitorIA - compatibilidade",content_category:"monitoria",status:true,
 }, "qualification:"+leadId+":Lead");
}


/** Count Protect client-side navigation without re-sending the initial PageView. */
export function syncMetaAdsProtectPageView(path: string) {
  if (!['monitoria.cam', 'www.monitoria.cam'].includes(window.location.hostname.toLowerCase())) return;
  if (!(path === '/protect' || path.startsWith('/protect/') || path === '/dashboard/protect')) {
    lastPageViewPath = path;
    return;
  }
  if (!initializeMetaAdsPixel() || lastPageViewPath === path) return;
  ensureFbq()?.('track', 'PageView');
  lastPageViewPath = path;
}

export function measureMetaAdsProtectConversionOnce(event: 'CompleteRegistration' | 'InitiateCheckout' | 'Purchase', id: string, cents?: number) {
  if (!['monitoria.cam', 'www.monitoria.cam'].includes(window.location.hostname.toLowerCase())) return false;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return false;
  if (event !== 'CompleteRegistration' && (!Number.isSafeInteger(cents) || (cents ?? 0) <= 0)) return false;
  const eventId = 'protect:' + (event === 'CompleteRegistration' ? 'organization:' : 'order:') + id + ':' + event;
  return measureOnce(eventId, event, {
    content_name: 'MonitorIA Protect',
    content_category: 'monitoria_protect',
    ...(event === 'CompleteRegistration' ? { status: true } : { currency: 'BRL', value: cents! / 100 }),
  }, eventId);
}

/** Only after the backend has recorded the actual download request. */
export function measureMetaAdsProtectDownloadOnce(id: string) {
  if (!['monitoria.cam','www.monitoria.cam'].includes(window.location.hostname.toLowerCase())) return false;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return false;
  const eventId = 'protect:download:' + id + ':Lead';
  return measureOnce(eventId, 'Lead', {content_category:'monitoria_protect',content_name:'download_protect'},eventId);
}
