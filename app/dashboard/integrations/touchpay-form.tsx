"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type {
  TouchPayConnection,
  TouchPayPointView,
  TouchPayProps,
  TouchPayResult,
  TouchPaySummary,
} from "@/src/touchpay/contract";
import { manageTouchPay } from "./touchpay-actions";
import styles from "./touchpay-form.module.css";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const number = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 });
const expired = "O prazo de confirmação terminou. Cole a chave de novo e refaça a conferência.";

function pointLabel(p: TouchPayPointView) {
  const box = p.machineBoxId === null ? "caixa não informado" : "caixa " + p.machineBoxId;
  return p.localName + " · PDV " + p.id + " · " + box;
}

function Summary({ data }: { data: TouchPaySummary }) {
  return (
    <div className={styles.summary}>
      <strong>
        Vendas de <time dateTime={data.day}>{data.day.split("-").reverse().join("/")}</time>
      </strong>
      <dl>
        <div>
          <dt>Vendas</dt>
          <dd>{number.format(data.saleCount)}</dd>
        </div>
        <div>
          <dt>Linhas de produto</dt>
          <dd>{number.format(data.lineCount)}</dd>
        </div>
        <div>
          <dt>Unidades</dt>
          <dd>{number.format(data.unitCount)}</dd>
        </div>
        <div>
          <dt>Valor total</dt>
          <dd>{money.format(data.totalCents / 100)}</dd>
        </div>
      </dl>
    </div>
  );
}

export function TouchPayForm({ sites, connections, yesterday }: TouchPayProps) {
  const router = useRouter();
  const bearer = useRef<HTMLInputElement>(null);
  const [siteId, setSiteId] = useState(sites.length === 1 ? sites[0]!.id : "");
  const [day, setDay] = useState(yesterday);
  const [result, setResult] = useState<TouchPayResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [deadline, setDeadline] = useState(0);
  const site = sites.find((s) => s.id === siteId);
  const locked = result?.status === "review" || result?.status === "choose";
  const validDay = !!day && day <= yesterday;

  function reset(next: TouchPayResult | null = null) {
    if (bearer.current) bearer.current.value = "";
    setDeadline(0);
    setConfirmed(false);
    setResult(next);
    setRemoveId(null);
  }

  // Also invalidate a review on return from a suspended tab or the back/forward cache.
  useEffect(() => {
    function leave() {
      reset();
    }
    function checkTime() {
      if (deadline && Date.now() >= deadline) reset({ status: "error", message: expired });
    }
    const timer = deadline
      ? window.setTimeout(
          () => reset({ status: "error", message: expired }),
          Math.max(0, deadline - Date.now()),
        )
      : undefined;
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", checkTime);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", checkTime);
    };
  }, [deadline]);

  async function send(form: FormData) {
    setBusy(true);
    try {
      const next = await manageTouchPay(form);
      if (next.status === "choose" || next.status === "review") {
        if (!bearer.current?.value || (deadline && Date.now() >= deadline)) {
          reset({ status: "error", message: expired });
          return;
        }
        setDeadline(deadline || Date.now() + 5 * 60_000);
        setConfirmed(false);
        setResult(next);
      } else {
        reset(next);
        if (next.status === "saved" || next.status === "removed") router.refresh();
      }
    } catch {
      reset({
        status: "error",
        message: "Não foi possível confirmar a operação. Atualize a página antes de tentar novamente.",
      });
    } finally {
      setBusy(false);
    }
  }

  function submit(input: HTMLFormElement) {
    if (busy || !site || !validDay || !bearer.current?.value || removeId) return;
    if (locked && Date.now() >= deadline) {
      reset({ status: "error", message: expired });
      return;
    }
    const form = new FormData();
    form.set("siteId", site.id);
    form.set("bearer", bearer.current.value);
    if (result?.status === "review") {
      if (!confirmed) return;
      form.set("intent", "save");
      form.set("proof", result.proof);
      form.set("confirmed", "yes");
      form.set("day", day);
    } else {
      form.set("intent", "check");
      form.set("day", day);
      if (result?.status === "choose")
        form.set("pointId", String(new FormData(input).get("pointId") ?? ""));
    }
    void send(form);
  }

  function existing(c: TouchPayConnection, intent: "remove" | "recheck") {
    if (busy || locked || (intent === "remove" ? removeId !== c.id : !validDay || removeId)) return;
    reset();
    const form = new FormData();
    form.set("intent", intent);
    form.set("siteId", c.siteId);
    form.set("connectionId", c.id);
    form.set("revision", c.revision);
    if (intent === "remove") form.set("confirmRemoval", "yes");
    else form.set("day", day);
    void send(form);
  }

  return (
    <div className={styles.root} aria-busy={busy}>
      <p>
        Confira as vendas de um dia encerrado antes de salvar a chave de cada unidade. Esta etapa não ativa
        câmeras nem gera cobrança.
      </p>
      <label className={styles.date}>
        Dia da conferência
        <input
          type="date"
          value={day}
          max={yesterday}
          required
          disabled={busy || locked || !!removeId}
          onChange={(e) => {
            setDay(e.target.value);
            setResult(null);
          }}
        />
      </label>
      {!validDay && <p role="alert">Escolha uma data até ontem.</p>}

      {connections.length > 0 && (
        <section>
          <h3>Vínculos salvos</h3>
          <ul className={styles.list}>
            {connections.map((c) => {
              const name = sites.find((s) => s.id === c.siteId)?.name ?? "Unidade indisponível";
              return (
                <li key={c.id} className={styles.panel}>
                  <strong>{name}</strong>
                  <p>{pointLabel(c.point)}</p>
                  <Summary data={c.summary} />
                  {removeId === c.id ? (
                    <>
                      <p>
                        Remover a chave deste PDV da MonitorIA? Para revogá-la na TouchPay, use o painel do
                        fornecedor.
                      </p>
                      <div className={styles.actions}>
                        <button type="button" disabled={busy} onClick={() => reset()}>
                          Cancelar
                        </button>
                        <button
                          type="button"
                          className={styles.danger}
                          disabled={busy}
                          onClick={() => existing(c, "remove")}
                        >
                          Confirmar remoção
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className={styles.actions}>
                      <button
                        type="button"
                        disabled={busy || locked || !!removeId || !validDay}
                        onClick={() => existing(c, "recheck")}
                      >
                        Conferir com a chave salva
                      </button>
                      <button
                        type="button"
                        className={styles.danger}
                        disabled={busy || locked || !!removeId}
                        onClick={() => {
                          reset();
                          setRemoveId(c.id);
                        }}
                      >
                        Remover chave
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div role="status" aria-live="polite">
        {busy
          ? "Aguarde, processando a solicitação…"
          : result && result.status !== "error"
            ? result.message
            : ""}
      </div>
      {result?.status === "error" && <p role="alert">{result.message}</p>}
      {result?.status === "empty" && (
        <p>
          {pointLabel(result.point)} · {result.summary.day.split("-").reverse().join("/")}. Escolha outro
          dia com vendas para conferir.
        </p>
      )}

      {sites.length === 0 ? (
        <p>Cadastre uma unidade para vincular um ponto de venda.</p>
      ) : (
        <form
          method="post"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            submit(e.currentTarget);
          }}
        >
          <h3>{connections.length ? "Cadastrar ou trocar uma chave" : "Cadastrar uma chave"}</h3>
          <div className={styles.fields}>
            <label>
              Unidade na MonitorIA
              <select
                required
                value={siteId}
                disabled={busy || locked || !!removeId}
                onChange={(e) => {
                  reset();
                  setSiteId(e.target.value);
                }}
              >
                <option value="">Selecione a unidade</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Chave de API da TouchPay (Bearer)
              <input
                ref={bearer}
                type="password"
                maxLength={4112}
                required
                autoComplete="new-password"
                autoCapitalize="none"
                spellCheck={false}
                autoCorrect="off"
                disabled={busy || !!removeId || !site}
                readOnly={locked}
                onInput={() => {
                  if (!locked) setResult(null);
                }}
              />
            </label>
          </div>
          <p>
            A chave fica protegida e não será exibida novamente. Para trocá-la, selecione a mesma unidade e
            confirme o mesmo PDV.
          </p>
          {result?.status === "choose" && (
            <label>
              Ponto de venda na TouchPay
              <select name="pointId" defaultValue="" required disabled={busy}>
                <option value="">Selecione o PDV e o caixa</option>
                {result.points.map((p) => (
                  <option key={p.id} value={p.id}>
                    {pointLabel(p)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {result?.status === "review" && (
            <div className={styles.panel}>
              <strong>{pointLabel(result.point)}</strong>
              <Summary data={result.summary} />
              <label className={styles.confirm}>
                <input
                  type="checkbox"
                  checked={confirmed}
                  required
                  disabled={busy}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                <span>
                  Confirmo que {pointLabel(result.point)} pertence à unidade <strong>{site?.name}</strong>{" "}
                  da MonitorIA.
                  {result.replacing && " Autorizo a substituição da chave atual."}
                </span>
              </label>
            </div>
          )}
          <div className={styles.actions}>
            <button
              type="submit"
              className={styles.primary}
              disabled={
                busy || !!removeId || !site || !validDay || (result?.status === "review" && !confirmed)
              }
            >
              {result?.status === "review"
                ? result.replacing
                  ? "Substituir chave"
                  : "Salvar vínculo e chave"
                : result?.status === "choose"
                  ? "Conferir PDV selecionado"
                  : "Conferir vendas"}
            </button>
            <button type="button" disabled={busy || !!removeId} onClick={() => reset()}>
              Cancelar
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
