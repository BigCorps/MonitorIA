"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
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
import { CloudStatusTimeline } from "./cloud-status-timeline";
import styles from "./dual-route.module.css";

type Step = "system" | "details" | "review";

type Errors = Extract<CloudIntakeValidation, { ok: false }>["errors"];

const stepLabels: Record<Step, string> = {
  system: "Como você vê as câmeras",
  details: "Equipamento",
  review: "Diagnóstico",
};

export function CloudAssistant({
  siteName,
  defaultCameraCount,
  whatsappNumber,
}: {
  siteName: string;
  defaultCameraCount: number;
  whatsappNumber: string;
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
  const [sendError, setSendError] = useState<string | null>(null);

  const gateway = useMemo(
    () => createConversationHandoffGateway({ whatsappNumber, siteName }),
    [whatsappNumber, siteName],
  );

  const validated = useMemo(() => validateCloudIntake(intake), [intake]);
  const diagnosis = validated.ok ? diagnoseCloudIntake(validated.intake) : null;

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
    const result = validateCloudIntake(intake);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    setIntake(result.intake);
    setStep("review");
  }

  async function prepareRequest() {
    setSending(true);
    setSendError(null);
    try {
      const result = await gateway.submit(intake);
      if (result.kind === "handoff") {
        setHandoffUrl(result.url);
      } else if (result.kind === "registered") {
        setSnapshot(result.snapshot);
      } else {
        setSendError(result.message);
      }
      const status = await gateway.getStatus();
      if (status) setSnapshot(status);
    } catch {
      setSendError("Não foi possível preparar a solicitação. Tente novamente ou fale com o suporte.");
    } finally {
      setSending(false);
    }
  }

  const stepOrder: Step[] = ["system", "details", "review"];
  const stepIndex = stepOrder.indexOf(step);
  const help = systemKindOptions[intake.systemKind].help;
  const showsApp = intake.systemKind === "app_camera" || intake.systemKind === "cloud_recording";
  const showsProvider = intake.systemKind === "vms" || intake.systemKind === "cloud_recording";

  return (
    <div className={styles.cloudGrid} data-testid="cloud-assistant">
      <div className={styles.cloudMain}>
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

            <CloudStatusTimeline snapshot={snapshot} diagnosisDone />

            {sendError ? <div className="form-alert error">{sendError}</div> : null}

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
