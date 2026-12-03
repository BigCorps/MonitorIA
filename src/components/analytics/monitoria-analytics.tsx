'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import {
  ANALYTICS_CONSENT_STORAGE_KEY,
  applyGoogleConsent,
  ensureGtag,
  trackEvent,
  trackEventOnce,
} from '@/src/lib/analytics';
import {
  initializeOpenAiAdsPixel,
  measureOpenAiAdsTrialStartedOnce,
} from '@/src/lib/openai-ads';
import {
  initializeMetaAdsPixel,
  syncMetaAdsProtectPageView,
  measureMetaAdsBeginCheckoutOnce,
  measureMetaAdsCompleteRegistrationOnce,
  measureMetaAdsPurchaseOnce,
  measureMetaAdsTrialStartedOnce,
} from '@/src/lib/meta-ads';

const GTM_ID = 'GTM-MXQX5Z8X';
const PRODUCTION_HOSTS = new Set([
  'monitoria.cam',
  'www.monitoria.cam',
  'vip.monitoria.cam',
]);

function normalize(value: string | null | undefined) {
  return (value || '').replace(/\s+/g, ' ').trim();
}

function clarityEvent(name: string) {
  if (typeof window === 'undefined') return;
  const clarity = (window as Window & {
    clarity?: (...args: unknown[]) => void;
  }).clarity;
  if (typeof clarity === 'function') clarity('event', name);
}

function parseBrl(value: string) {
  const match = value.match(/R\$\s*([0-9.]+(?:,[0-9]{2})?)/i);
  if (!match) return null;
  const parsed = Number(match[1].replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

function loadGtm() {
  if (document.getElementById('monitoria-gtm-script')) return;

  let granted = false;
  try { granted = localStorage.getItem(ANALYTICS_CONSENT_STORAGE_KEY) === 'granted'; } catch { return; }
  if (!granted) return;

  ensureGtag();
  applyGoogleConsent(granted, 'default');

  const script = document.createElement('script');
  script.id = 'monitoria-gtm-script';
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtm.js?id=${GTM_ID}`;
  document.head.appendChild(script);
}

function inspectState() {
  const text = normalize(document.body?.innerText);
  const url = new URL(window.location.href);
  const host = url.hostname.toLowerCase();
  const vipLanding = host === 'vip.monitoria.cam' && url.pathname === '/';

  if (vipLanding && url.searchParams.get('contato') === 'enviado') {
    if (
      trackEventOnce('vip:lead:submitted', 'vip_lead_submit', {
        product: 'monitoria_vip',
        source: 'vip_landing',
      })
    ) {
      clarityEvent('vip_lead_submit');
    }
  }

  // Somente o sucesso explícito do backend autoriza evento de teste.
  const trialStarted = url.searchParams.get('conversion') === 'trial_started';
  const conversionId = url.searchParams.get('conversion_id') || '';
  const trialId = /^trial:([0-9a-f-]{36}):StartTrial$/i.exec(conversionId)?.[1];
  const organizationId = /^organization:([0-9a-f-]{36}):CompleteRegistration$/i.exec(conversionId)?.[1];

  if (url.searchParams.get('conversion') === 'signup_completed') {
    trackEventOnce('signup:completed', 'sign_up', {
      product: 'monitoria',
      method: 'guided_onboarding',
    });
    measureMetaAdsCompleteRegistrationOnce(organizationId);
  }

  if (trialStarted) {
    trackEventOnce('trial:start', 'trial_start', {
      product: 'monitoria',
      trial_type: 'self_service_24h',
    });
    measureOpenAiAdsTrialStartedOnce();
    measureMetaAdsTrialStartedOnce(trialId);
  }

  const invoiceId = url.searchParams.get('invoice');
  const billingPage = url.pathname.includes('/dashboard/billing');
  if (billingPage && invoiceId) {
    const pixSection = Array.from(
      document.querySelectorAll('section'),
    ).find((section) =>
      normalize(section.textContent).includes('PAGAMENTO PIX BIGCORPS'),
    );
    const sectionText = normalize(pixSection?.textContent);
    const value = parseBrl(sectionText);

    trackEventOnce(`checkout:${invoiceId}`, 'begin_checkout', {
      product: 'monitoria',
      currency: 'BRL',
      value: value ?? undefined,
      transaction_id: invoiceId,
    });
    measureMetaAdsBeginCheckoutOnce(invoiceId, value);

    if (sectionText.includes('Pagamento confirmado')) {
      trackEventOnce(`purchase:${invoiceId}`, 'purchase', {
        product: 'monitoria',
        currency: 'BRL',
        value: value ?? undefined,
        transaction_id: invoiceId,
      });
      measureMetaAdsPurchaseOnce(invoiceId, value);
    }
  }
}

export function MonitoriaAnalytics() {
  const pathname = usePathname();
  useEffect(() => {
    if (pathname) syncMetaAdsProtectPageView(pathname);
  }, [pathname]);
  useEffect(() => {
    const host = window.location.hostname.toLowerCase();
    if (!PRODUCTION_HOSTS.has(host)) return;

    // No subdomínio VIP, pixels de marketing ficam somente na landing pública.
    // Clarity também é montado apenas nessa página.
    if (host === 'vip.monitoria.cam' && window.location.pathname !== '/') {
      return;
    }

    loadGtm();
    window.addEventListener('monitoria:measurement-consent', loadGtm);

    if (host !== 'vip.monitoria.cam') {
      initializeOpenAiAdsPixel();
      initializeMetaAdsPixel();
    }

    const clickHandler = (event: MouseEvent) => {
      const target =
        event.target instanceof Element ? event.target : null;
      if (!target) return;

      const actionable = target.closest('a,button');
      if (!actionable) return;

      const vipEvent = actionable.getAttribute('data-vip-event');
      if (vipEvent) {
        trackEvent('vip_cta_click', {
          product: 'monitoria_vip',
          action: vipEvent,
          link_url:
            actionable instanceof HTMLAnchorElement
              ? actionable.getAttribute('href') || ''
              : '',
        });
        clarityEvent(`vip_${vipEvent}`);
      }

      if (!(actionable instanceof HTMLAnchorElement)) return;

      const href = actionable.getAttribute('href') || '';
      const label = normalize(actionable.textContent);

      if (
        href.includes('/login?criar=1') ||
        /começar o teste grátis/i.test(label)
      ) {
        trackEvent('trial_cta_click', {
          product: 'monitoria',
          link_url: href,
        });
      }
    };

    document.addEventListener('click', clickHandler, true);

    let queued = false;
    const inspect = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        inspectState();
      });
    };

    inspect();
    const observer = new MutationObserver(inspect);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    return () => {
      window.removeEventListener('monitoria:measurement-consent', loadGtm);
      document.removeEventListener('click', clickHandler, true);
      observer.disconnect();
    };
  }, []);

  return null;
}
