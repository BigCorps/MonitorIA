"use client";

import { useEffect } from "react";
import { measureMetaAdsProtectConversionOnce } from "@/src/lib/meta-ads";

type OrderConversion = { id: string; cents: number };
export function ProtectMetaConversions({ registration, checkout, purchase }: {
  registration?: string;
  checkout?: OrderConversion;
  purchase?: OrderConversion;
}) {
  const checkoutId = checkout?.id, checkoutCents = checkout?.cents;
  const purchaseId = purchase?.id, purchaseCents = purchase?.cents;
  useEffect(() => {
    const send = () => {
      if (registration) measureMetaAdsProtectConversionOnce("CompleteRegistration", registration);
      if (checkoutId) measureMetaAdsProtectConversionOnce("InitiateCheckout", checkoutId, checkoutCents);
      if (purchaseId) measureMetaAdsProtectConversionOnce("Purchase", purchaseId, purchaseCents);
    };
    send();
    window.addEventListener("monitoria:measurement-consent", send);
    return () => window.removeEventListener("monitoria:measurement-consent", send);
  }, [registration, checkoutId, checkoutCents, purchaseId, purchaseCents]);
  return null;
}
