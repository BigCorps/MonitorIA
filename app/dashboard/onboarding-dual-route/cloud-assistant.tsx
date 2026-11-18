"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CLOUD_CAMERA_COUNT_MAX,
  CLOUD_CAMERA_COUNT_MIN,
  CLOUD_NOTES_MAX,
  CLOUD_SYSTEM_KINDS,
  CLOUD_TEXT_MAX,
  CLOUD_VIEWING_PLACES,
  type CloudAssistedIntake,
  type CloudAssistedStatusSnapshot,
  type CloudSystemKind,
} from "@/src/onboarding/dual-route/contract";
import {
  brandOptions,
  credentialsNotice,
  systemKindOptions,
  trialClockNotice,
  viewingPlaceOptions,
} from "@/src/onboarding/dual-route/copy";
import {
  brandLabel,
  createEmptyCloudIntake,
  diagnoseCloudIntake,
  validateCloudIntake,
  type CloudIntakeValidation,
} from "@/src/onboarding/dual-route/intake";
import { createConversationHandoffGateway } from "@/src/onboarding/dual-route/gateway";
import {
  ensureIntent,
  lastIntent,
  modeForSystemKind,
  nextPollDelay,
  rememberRequest,
  type AssistedMode,
  type KeyValueStorage,
} from "@/src/onboarding/dual-route/persistence";
import { createCloudAssistedGateway } from "@/src/cloud-assisted/dual-route-gateway";
import { normalizeBrazilWhatsapp } from "@/src/cloud-assisted/whatsapp-contact";
import { CloudStatusTimeline } from "./cloud-status-timeline";
import styles from "./dual-route.module.css";

type Step = "system" | "details" | "review" | "tracking";

type Errors = Extract<CloudIntakeValidation, { ok: false }>["errors"];

type BackendGateway = ReturnType<typeof createCloudAssistedGateway>;

const stepLabels: Record<Exclude<Step, "tracking">, string> = {
  system: "Como você vê as câmeras",
  details: "Equipamento",
  review: "Diagnóstico",
};

function browserStorage(): KeyValueStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function newUuid(): string {
  return crypto.randomUUID();
}

export function CloudAssistant({
  siteId,
  siteName,
  defaultCameraCount,
  whatsappNumber,
  backendEnabled = false,
  canRequest = true,
}: {
  siteId: string;
  siteName: string;
  defaultCameraCount: number;
  whatsappNumber: string;
  /** Decidido no servidor: as duas flags ligadas no ambiente autorizado. */
  backendEnabled?: boolean;
  /** Owner/admin podem solicitar; os demais só acompanham. */
  canRequest?: boolean;
}) {
  const [step, setStep] = useState<Step>("system");
  const [intake, setIntake] = useState<CloudAssistedIntake>(() =>
    createEmptyCloudIntake(defaultCameraCount),
  );
  const [systemChosen, setSystemChosen] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const [handoffOpened, setHandoffOpened] = useState(false);
  const [snapshot, setSnapshot] = useState<CloudAssistedStatusSnapshot | null>(null);
  const [sending, setSending] = useState(false);
  const [contactWhatsapp, setContactWhatsapp] = useState("");
  const [contactConsent, setContactConsent] = useState(false);
  const [contactError, setContactError] = useState<string | null>(null);
  const [savingContact, setSavingContact] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  /** Pedido aceito pelo serviço, mas andamento ainda não confirmado pela leitura. */
  const [receiptPending, setReceiptPending] = useState(false);
  const [checkingExisting, setCheckingExisting] = useState(backendEnabled);
  const [pollFailures, setPollFailures] = useState(0);

  const backendRef = useRef<{ mode: AssistedMode; gateway: BackendGateway } | null>(null);

  // Atendimento por WhatsApp: caminho padrão sem backend e alternativa quando ele falha.
  const handoffGateway = useMemo(
    () => createConversationHandoffGateway({ whatsappNumber, siteName }),
    [whatsappNumber, siteName],
  );

  const validated = useMemo(() => validateCloudIntake(intake), [intake]);
  const diagnosis = validated.ok ? diagnoseCloudIntake(validated.intake) : null;

  const backendFor = useCallback(
    (mode: AssistedMode): BackendGateway => {
      const current = backendRef.current;
      if (current && current.mode === mode) return current.gateway;
      const intent = ensureIntent(browserStorage(), siteId, mode, newUuid);
      const gateway = createCloudAssistedGateway({
        siteId,
        idempotencyKey: intent.idempotencyKey,
        requestId: intent.requestId ?? undefined,
        enabled: backendEnabled,
      });
      backendRef.current = { mode, gateway };
      return gateway;
    },
    [backendEnabled, siteId],
  );

  const remember = useCallback(() => {
    const current = backendRef.current;
    const requestId = current?.gateway.getRequestId();
    if (current && requestId) rememberRequest(browserStorage(), siteId, current.mode, requestId);
  }, [siteId]);

  // Recupera o pedido deste local após recarregar a página (ou em outro aparelho).
  useEffect(() => {
    if (!backendEnabled) return;
    let cancelled = false;
    (async () => {
      const stored = lastIntent(browserStorage(), siteId);
      const gateway = backendFor(stored?.mode ?? "cloud_assisted");
      const status = await gateway.getStatus();
      if (cancelled) return;
      if (status) {
        remember();
        setSnapshot(status);
        setStep("tracking");
      } else if (stored?.requestId) {
        // Havia um pedido registrado: não alegar que ele não existe.
        setReceiptPending(true);
        setStep("tracking");
      }
      setCheckingExisting(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [backendEnabled, backendFor, remember, siteId]);

  // Leitura do andamento real: só com a página visível, mínimo 15 s, recuo em erro.
  const tracking = step === "tracking" || snapshot !== null || receiptPending;
  const finished = snapshot?.state === "incompatible";
  useEffect(() => {
    if (!backendEnabled || !tracking || finished) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (document.visibilityState !== "visible") return;
      timer = setTimeout(async () => {
        const gateway = backendRef.current?.gateway;
        const status = gateway ? await gateway.getStatus() : null;
        if (status) {
          remember();
          setSnapshot(status);
          setReceiptPending(false);
          setPollFailures(0);
        } else {
          // Falha de leitura mantém o último estado conhecido; nunca o promove.
          setPollFailures((value) => value + 1);
        }
      }, nextPollDelay(pollFailures, snapshot?.state === "ready"));
    };
    const onVisibility = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      schedule();
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [backendEnabled, tracking, finished, pollFailures, snapshot, remember]);

  function update<K extends keyof CloudAssistedIntake>(key: K, value: CloudAssistedIntake[K]) {
    setIntake((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setHandoffUrl(null);
    setHandoffOpened(false);
  }

  function chooseSystem(kind: CloudSystemKind) {
    update("systemKind", kind);
    setSystemChosen(true);
  }

  function goToReview() {
    if (backendEnabled && canRequest && (!normalizeBrazilWhatsapp(contactWhatsapp) || !contactConsent)) {
      setContactError("Informe um WhatsApp válido com DDD e autorize o contato sobre esta conexão.");
      return;
    }
    setContactError(null);
    const result = validateCloudIntake(intake);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    setIntake(result.intake);
    setStep("review");
  }

  async function saveContact() {
    const normalized = normalizeBrazilWhatsapp(contactWhatsapp);
    if (!normalized || !contactConsent) {
      setContactError("Informe seu WhatsApp com DDD e confirme a autorização de contato.");
      return;
    }
    const requestId = backendRef.current?.gateway.getRequestId()
      ?? lastIntent(browserStorage(), siteId)?.requestId;
    if (!requestId) {
      setContactError("Não foi possível localizar a solicitação. Atualize a página.");
      return;
    }
    setSavingContact(true);
    setContactError(null);
    try {
      const response = await fetch("/api/onboarding/cloud-assisted", {
        method: "PATCH",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId, contactWhatsapp: normalized, contactConsent: true,
        }),
      });
      if (!response.ok) throw new Error("contact_unavailable");
      setSnapshot((current) => current ? { ...current, contactProvided: true } : current);
    } catch {
      setContactError("Não conseguimos salvar seu WhatsApp. Tente novamente.");
    } finally {
      setSavingContact(false);
    }
  }

  async function openHandoff(message: string | null) {
    const result = await handoffGateway.submit(intake);
    if (result.kind === "handoff") setHandoffUrl(result.url);
    setSendError(message);
  }

  async function prepareRequest() {
    setSending(true);
    setSendError(null);
    try {
      const checked = validateCloudIntake(intake);
      if (!checked.ok) {
        setErrors(checked.errors);
        setStep("details");
        return;
      }
      if (!backendEnabled || !canRequest) {
        await openHandoff(null);
        return;
      }
      const normalized = normalizeBrazilWhatsapp(contactWhatsapp);
      if (!normalized || !contactConsent) {
        setContactError("Informe seu WhatsApp com DDD e autorize o contato sobre esta conexão.");
        setStep("details");
        return;
      }
      const gateway = backendFor(modeForSystemKind(checked.intake.systemKind));
      const result = await gateway.submit({
        ...checked.intake, contactWhatsapp: normalized, contactConsent: true,
      });
      if (result.kind === "registered") {
        remember();
        setSnapshot(result.snapshot);
        setStep("tracking");
        return;
      }
      // Pedido já existente neste local, ou recibo aceito com leitura falha.
      const status = await gateway.getStatus();
      if (status) {
        remember();
        setSnapshot(status);
        setStep("tracking");
        return;
      }
      if (gateway.getRequestId()) {
        remember();
        setReceiptPending(true);
        setStep("tracking");
        return;
      }
      await openHandoff(
        "Não foi possível registrar a solicitação agora. Você pode tentar de novo ou falar com a equipe da MonitorIA pelo WhatsApp.",
      );
    } catch {
      await openHandoff(
        "Não foi possível registrar a solicitação agora. Você pode tentar de novo ou falar com a equipe da MonitorIA pelo WhatsApp.",
      );
    } finally {
      setSending(false);
    }
  }

  const stepOrder: Exclude<Step, "tracking">[] = ["system", "details", "review"];
  const stepIndex = step === "tracking" ? stepOrder.length : stepOrder.indexOf(step);
  const usesBackend = backendEnabled && canRequest;
  const help = systemKindOptions[intake.systemKind].help;
  const showsApp = intake.systemKind === "app_camera" || intake.systemKind === "cloud_recording";
  const showsProvider = intake.systemKind === "vms" || intake.systemKind === "cloud_recording";

  return (
    <div className={styles.cloudGrid} data-testid="cloud-assistant">
      <div className={styles.cloudMain}>
        {checkingExisting ? (
          <div className={styles.clockNote} role="status">Conferindo se já existe uma solicitação para este local…</div>
        ) : null}

        <ol className={styles.assistantSteps} aria-label="Etapas do assistente sem computador">
          {stepOrder.map((item, index) => (
            <li key={item} data-current={index === stepIndex} data-complete={index < stepIndex}>
              <span aria-hidden="true">{index < stepIndex ? "✓" : index + 1}</span>
              {stepLabels[item]}
            </li>
          ))}
        </ol>

        {step === "system" ? (
          <fieldset className={styles.fieldset}>
            <legend>Como você vê as câmeras hoje?</legend>
            <p className={styles.fieldHint}>Escolha a opção mais parecida. Se tiver dúvida, escolha “Não sei”.</p>
            <div className={styles.systemGrid}>
              {CLOUD_SYSTEM_KINDS.map((kind) => {
                const option = systemKindOptions[kind];
                const checked = systemChosen && intake.systemKind === kind;
                return (
                  <label key={kind} className={styles.systemOption} data-checked={checked}>
                    <input
                      type="radio"
                      name="cloud_system_kind"
                      value={kind}
                      checked={checked}
                      onChange={() => chooseSystem(kind)}
                    />
                    <strong>{option.title}</strong>
                    <span>{option.description}</span>
                  </label>
                );
              })}
            </div>
            <div className={styles.stepActions}>
              <button
                type="button"
                className="panel-primary-action"
                disabled={!systemChosen}
                onClick={() => setStep("details")}
              >
                Continuar
              </button>
            </div>
          </fieldset>
        ) : null}

        {step === "details" ? (
          <div className={styles.fieldset}>
            <h3 className={styles.stepTitle}>Conte um pouco sobre o equipamento</h3>
            <p className={styles.fieldHint}>Só o que você souber. Nada aqui é obrigatório além da quantidade.</p>

            <div className={styles.formGrid}>
              <label className={styles.field}>
                <span>Marca</span>
                <select
                  value={intake.brand}
                  onChange={(event) => update("brand", event.target.value)}
                >
                  <option value="unknown">Não sei</option>
                  {brandOptions.map((brand) => (
                    <option key={brand} value={brand}>{brand}</option>
                  ))}
                  <option value="other">Outra marca</option>
                </select>
              </label>

              {intake.brand === "other" ? (
                <label className={styles.field}>
                  <span>Qual marca?</span>
                  <input
                    type="text"
                    value={intake.brandOther}
                    maxLength={CLOUD_TEXT_MAX}
                    autoComplete="off"
                    aria-invalid={Boolean(errors.brandOther)}
                    onChange={(event) => update("brandOther", event.target.value)}
                  />
                  {errors.brandOther ? <small className={styles.fieldError}>{errors.brandOther}</small> : null}
                </label>
              ) : null}

              <label className={styles.field}>
                <span>Modelo (se souber)</span>
                <input
                  type="text"
                  value={intake.model}
                  maxLength={CLOUD_TEXT_MAX}
                  autoComplete="off"
                  placeholder="Ex.: MHDX 1104"
                  aria-invalid={Boolean(errors.model)}
                  onChange={(event) => update("model", event.target.value)}
                />
                {errors.model ? <small className={styles.fieldError}>{errors.model}</small> : null}
              </label>

              <label className={styles.field}>
                <span>Quantas câmeras?</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={CLOUD_CAMERA_COUNT_MIN}
                  max={CLOUD_CAMERA_COUNT_MAX}
                  value={intake.cameraCount}
                  onChange={(event) => update("cameraCount", Number(event.target.value))}
                />
              </label>

              {showsApp ? (
                <label className={styles.field}>
                  <span>Nome do aplicativo</span>
                  <input
                    type="text"
                    value={intake.appName}
                    maxLength={CLOUD_TEXT_MAX}
                    autoComplete="off"
                    aria-invalid={Boolean(errors.appName)}
                    onChange={(event) => update("appName", event.target.value)}
                  />
                  {errors.appName ? <small className={styles.fieldError}>{errors.appName}</small> : null}
                </label>
              ) : null}

              {showsProvider ? (
                <label className={styles.field}>
                  <span>{intake.systemKind === "vms" ? "Empresa ou sistema de monitoramento" : "Serviço de nuvem contratado"}</span>
                  <input
                    type="text"
                    value={intake.providerName}
                    maxLength={CLOUD_TEXT_MAX}
                    autoComplete="off"
                    aria-invalid={Boolean(errors.providerName)}
                    onChange={(event) => update("providerName", event.target.value)}
                  />
                  {errors.providerName ? <small className={styles.fieldError}>{errors.providerName}</small> : null}
                </label>
              ) : null}

              <label className={styles.field}>
                <span>Onde você costuma assistir?</span>
                <select
                  value={intake.viewingPlace}
                  onChange={(event) => update("viewingPlace", event.target.value as CloudAssistedIntake["viewingPlace"])}
                >
                  {CLOUD_VIEWING_PLACES.map((place) => (
                    <option key={place} value={place}>{viewingPlaceOptions[place]}</option>
                  ))}
                </select>
              </label>

              <label className={`${styles.field} ${styles.fieldWide}`}>
                <span>Algo mais que ajude? (opcional)</span>
                <textarea
                  rows={3}
                  value={intake.notes}
                  maxLength={CLOUD_NOTES_MAX}
                  placeholder="Ex.: o aparelho fica no escritório, perto do roteador."
                  aria-invalid={Boolean(errors.notes)}
                  onChange={(event) => update("notes", event.target.value)}
                />
                {errors.notes ? <small className={styles.fieldError}>{errors.notes}</small> : null}
              </label>
            </div>

            <div className={styles.contactCapture}>
              <label className={styles.contactField}>
                <span>WhatsApp para nossa equipe entrar em contato</span>
                <input
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="(11) 99999-9999"
                  maxLength={40}
                  value={contactWhatsapp}
                  aria-invalid={Boolean(contactError)}
                  onChange={(event) => { setContactWhatsapp(event.target.value); setContactError(null); }}
                />
              </label>
              <label className={styles.contactConsent}>
                <input type="checkbox" checked={contactConsent}
                  onChange={(event) => { setContactConsent(event.target.checked); setContactError(null); }} />
                <span>Autorizo a MonitorIA a me contatar por WhatsApp somente sobre esta solicitação de conexão.</span>
              </label>
              {contactError && <p role="alert" className={styles.fieldError}>{contactError}</p>}
            </div>

            <div className={styles.privacyNote} role="note">
              <strong>Sem senhas.</strong> {credentialsNotice}
            </div>

            <div className={styles.stepActions}>
              <button type="button" className="panel-secondary-action" onClick={() => setStep("system")}>
                Voltar
              </button>
              <button type="button" className="panel-primary-action" onClick={goToReview}>
                Ver diagnóstico
              </button>
            </div>
          </div>
        ) : null}

        {step === "review" && diagnosis && validated.ok ? (
          <div className={styles.fieldset}>
            <div className={styles.diagnosis} data-outcome={diagnosis.outcome} role="status">
              <span>DIAGNÓSTICO INICIAL</span>
              <h3>{diagnosis.title}</h3>
              <p>{diagnosis.summary}</p>
              <ul>
                {diagnosis.nextSteps.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>

            <dl className={styles.summaryList}>
              <div><dt>Como vê as câmeras</dt><dd>{systemKindOptions[validated.intake.systemKind].title}</dd></div>
              <div><dt>Marca</dt><dd>{brandLabel(validated.intake)}</dd></div>
              {validated.intake.model ? <div><dt>Modelo</dt><dd>{validated.intake.model}</dd></div> : null}
              {validated.intake.appName ? <div><dt>Aplicativo</dt><dd>{validated.intake.appName}</dd></div> : null}
              {validated.intake.providerName ? <div><dt>Empresa ou serviço</dt><dd>{validated.intake.providerName}</dd></div> : null}
              <div><dt>Câmeras</dt><dd>{validated.intake.cameraCount}</dd></div>
            </dl>

            <div className={styles.clockNote} role="note">{trialClockNotice}</div>

            <CloudStatusTimeline snapshot={snapshot} diagnosisDone statusFresh={pollFailures === 0 && !receiptPending} />

            {backendEnabled && !canRequest ? (
              <div className={styles.privacyNote} role="note">
                Somente quem administra a conta pode registrar a solicitação. Você ainda pode falar com a equipe
                da MonitorIA pelo WhatsApp.
              </div>
            ) : null}

            {sendError ? <div className="form-alert error" role="alert">{sendError}</div> : null}

            {handoffUrl ? (
              <div className={styles.handoffBox}>
                <strong>{handoffOpened ? "Conversa aberta" : "Solicitação pronta para enviar"}</strong>
                <p>
                  {handoffOpened
                    ? "Envie a mensagem que abriu no WhatsApp. A equipe da MonitorIA responde por lá e combina com você o próximo passo."
                    : "Abra a conversa e envie a mensagem já preenchida. Ela contém somente as respostas acima, sem nenhuma senha."}
                </p>
                <a
                  href={handoffUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="panel-primary-action"
                  onClick={() => setHandoffOpened(true)}
                >
                  {handoffOpened ? "Abrir a conversa de novo" : "Enviar pelo WhatsApp"}
                </a>
                {usesBackend ? (
                  <button type="button" className="panel-secondary-action" onClick={prepareRequest} disabled={sending}>
                    {sending ? "Tentando…" : "Tentar registrar de novo"}
                  </button>
                ) : null}
              </div>
            ) : (
              <div className={styles.stepActions}>
                <button type="button" className="panel-secondary-action" onClick={() => setStep("details")}>
                  Corrigir respostas
                </button>
                <button type="button" className="panel-primary-action" onClick={prepareRequest} disabled={sending}>
                  {sending ? "Preparando…" : "Solicitar conexão"}
                </button>
              </div>
            )}
          </div>
        ) : null}

        {step === "tracking" ? (
          <div className={styles.fieldset} data-testid="cloud-tracking">
            <h3 className={styles.stepTitle}>Acompanhe a conexão das suas câmeras</h3>
            <p className={styles.fieldHint}>
              A equipe da MonitorIA cuida da conexão com você. Esta página se atualiza sozinha enquanto estiver aberta.
            </p>
            {snapshot && snapshot.state !== "incompatible" && (
              <div className={styles.receivedNotice} role="status">
                <strong>Recebemos sua solicitação!</strong>
                <p>Nossa equipe já recebeu as informações da sua câmera e vai avaliar como fazer a conexão por nuvem. {
                  snapshot.contactProvided
                    ? "Entraremos em contato pelo WhatsApp informado para combinar os próximos passos."
                    : "Para combinarmos os próximos passos, informe abaixo o WhatsApp para contato."
                }</p>
                <small>Não precisa enviar outra solicitação. A conexão ainda está sendo preparada.</small>
              </div>
            )}
            {backendEnabled && canRequest && snapshot && !snapshot.contactProvided && snapshot.state !== "incompatible" && (
              <div className={styles.contactCapture}>
                <label className={styles.contactField}>
                  <span>Seu WhatsApp com DDD</span>
                  <input type="tel" inputMode="tel" autoComplete="tel" maxLength={40}
                    placeholder="(11) 99999-9999"
                    aria-invalid={Boolean(contactError)}
                    value={contactWhatsapp}
                    onChange={(event) => { setContactWhatsapp(event.target.value); setContactError(null); }} />
                </label>
                <label className={styles.contactConsent}>
                  <input type="checkbox" checked={contactConsent}
                    onChange={(event) => { setContactConsent(event.target.checked); setContactError(null); }} />
                  <span>Autorizo a MonitorIA a me contatar por WhatsApp sobre esta conexão.</span>
                </label>
                {contactError && <p role="alert" className={styles.fieldError}>{contactError}</p>}
                <button type="button" className="panel-primary-action" disabled={savingContact}
                  onClick={() => void saveContact()}>
                  {savingContact ? "Salvando…" : "Salvar WhatsApp para contato"}
                </button>
              </div>
            )}
            {receiptPending && !snapshot ? (
              <div className={styles.clockNote} role="status">
                Sua solicitação foi recebida. O andamento aparece aqui em instantes; não é preciso enviar de novo.
              </div>
            ) : null}
            <div className={styles.clockNote} role="note">{trialClockNotice}</div>
            <CloudStatusTimeline snapshot={snapshot} diagnosisDone statusFresh={pollFailures === 0 && !receiptPending} />
            {pollFailures > 0 ? (
              <div className={styles.privacyNote} role="status">
                Não conseguimos atualizar o andamento agora. Vamos tentar de novo automaticamente.
              </div>
            ) : null}
            <div className={styles.inlineActions}>
              <a
                href={handoffGatewayUrl(whatsappNumber)}
                target="_blank"
                rel="noopener noreferrer"
                className="panel-secondary-action"
              >
                Falar com a equipe pelo WhatsApp
              </a>
            </div>
          </div>
        ) : null}
      </div>

      <aside className={styles.helpAside} aria-label="Ajuda">
        <strong>Precisa de ajuda?</strong>
        {systemChosen ? <p>{help}</p> : <p>Se não souber responder, escolha “Não sei”. A equipe da MonitorIA ajuda a identificar.</p>}
        <p>Você não precisa instalar programas nem digitar comandos.</p>
        <div className={styles.helpActions}>
          <button type="button" className="panel-secondary-action" data-monitoria-support-open="monitoria">
            Falar com o suporte
          </button>
          <Link href="/dashboard/recordings" className="panel-secondary-action">
            Enquanto isso, testar com uma gravação
          </Link>
        </div>
      </aside>
    </div>
  );
}

function handoffGatewayUrl(whatsappNumber: string): string {
  const digits = whatsappNumber.replace(/\D/g, "");
  const text = encodeURIComponent(
    "Olá! Já pedi para conectar minhas câmeras à MonitorIA sem computador e quero falar sobre o andamento.",
  );
  return `https://wa.me/${digits}?text=${text}`;
}
