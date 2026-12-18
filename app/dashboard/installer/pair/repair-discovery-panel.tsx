"use client";

import {
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  cancelDiscoveryAction,
  getDiscoveryStatusAction,
  startDiscoveryAction,
  type DiscoveryStartState,
  type DiscoveryStatus,
} from "../../cameras/discovery/actions";
import discoveryStyles from "../../cameras/discovery/discovery.module.css";

const initialState: DiscoveryStartState = {
  status: "idle",
};

const stepLabels: Record<string, string> = {
  queued:
    "Avisando o novo Agent deste local.",
  starting:
    "O novo Agent começou a procurar.",
  scanning:
    "Procurando câmeras nesta rede.",
  testing:
    "Testando a imagem de cada câmera encontrada.",
  saving:
    "Associando as câmeras ao local.",
  done: "Busca concluída.",
};

type Props = {
  agentId: string;
  defaultCameraCount: number;
  onCompleted: (result: {
    connected: number;
    alreadyConnected: number;
  }) => void;
};

export function RepairDiscoveryPanel(props: Props) {
  const [attempt, setAttempt] = useState(0);
  const [cameraCount, setCameraCount] = useState(
    String(Math.max(props.defaultCameraCount, 1)),
  );
  const [username, setUsername] = useState("admin");

  // Remount only the discovery attempt, not the pairing flow. Old action
  // results, polling, and password input must not survive a new attempt.
  return (
    <RepairDiscoveryAttempt
      key={`${props.agentId}:${attempt}`}
      {...props}
      cameraCount={cameraCount}
      username={username}
      setCameraCount={setCameraCount}
      setUsername={setUsername}
      onRetry={() => setAttempt((value) => value + 1)}
    />
  );
}

type AttemptProps = Props & {
  cameraCount: string;
  username: string;
  setCameraCount: (value: string) => void;
  setUsername: (value: string) => void;
  onRetry: () => void;
};

function RepairDiscoveryAttempt({
  agentId,
  onCompleted,
  cameraCount,
  username,
  setCameraCount,
  setUsername,
  onRetry,
}: AttemptProps) {
  const [
    state,
    formAction,
    pending,
  ] = useActionState(
    startDiscoveryAction,
    initialState,
  );
  const [
    status,
    setStatus,
  ] =
    useState<DiscoveryStatus | null>(
      null,
    );
  const runIdRef =
    useRef<string | null>(null);
  const completionSent =
    useRef(false);
  const runId =
    state.status === "started"
      ? state.runId ?? null
      : null;

  useEffect(() => {
    runIdRef.current = runId;
    if (!runId) return;

    let cancelled = false;
    let completionTimer:
      | ReturnType<
          typeof setTimeout
        >
      | null = null;

    let pollTimer: ReturnType<typeof setTimeout> | null = null;

    async function check() {
      try {
        const next =
          await getDiscoveryStatusAction(
            runId as string,
          );

        if (!cancelled) {
          setStatus(next);

          const totalConnected =
            next.connected +
            next.alreadyConnected;
          const expected =
            Math.max(
              next.cameraCountHint,
              1,
            );

          if (
            next.status ===
              "completed" &&
            totalConnected >=
              expected &&
            !completionSent.current
          ) {
            completionSent.current =
              true;
            completionTimer =
              setTimeout(() => {
                onCompleted({
                  connected:
                    next.connected,
                  alreadyConnected:
                    next.alreadyConnected,
                });
              }, 900);
          }
        }

        if (["completed", "failed", "expired", "canceled"].includes(next.status)) {
          return;
        }
      } catch {
        // A temporary failure must not force another pairing.
      }
      if (!cancelled) pollTimer = setTimeout(() => void check(), 2_000);
    }

    void check();

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      if (completionTimer) {
        clearTimeout(
          completionTimer,
        );
      }
    };
  }, [runId, onCompleted]);

  const running =
    Boolean(runId) &&
    (status === null ||
      status.status ===
        "pending" ||
      status.status ===
        "running");

  const finished =
    status !== null &&
    [
      "completed",
      "failed",
      "expired",
      "canceled",
    ].includes(status.status);

  if (running) {
    const percent =
      status?.percent ?? 0;
    const label =
      stepLabels[
        status?.step ?? "queued"
      ] ?? stepLabels.queued;

    return (
      <div
        className={`${discoveryStyles.progressCard} ${discoveryStyles.embedded}`}
      >
        <h2>
          Associando as câmeras
        </h2>
        <div
          className={
            discoveryStyles.bar
          }
          role="progressbar"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span
            style={{
              width: `${Math.max(
                percent,
                4,
              )}%`,
            }}
          />
        </div>
        <p
          className={
            discoveryStyles.step
          }
        >
          {status?.message ??
            label}
        </p>
        <p
          className={
            discoveryStyles.hint
          }
        >
          A busca está presa ao Agent
          que acabou de ser conectado
          neste local.
        </p>
        <button
          type="button"
          className={
            discoveryStyles.secondary
          }
          onClick={() => {
            const current =
              runIdRef.current;
            if (current) {
              void cancelDiscoveryAction(
                current,
              );
            }
          }}
        >
          Parar a busca
        </button>
      </div>
    );
  }

  if (finished && status) {
    const totalConnected =
      status.connected +
      status.alreadyConnected;
    const missing = Math.max(
      Math.max(status.cameraCountHint, 1) -
        totalConnected,
      0,
    );

    return (
      <div
        className={`${discoveryStyles.resultCard} ${discoveryStyles.embedded}`}
      >
        {status.status ===
        "completed" ? (
          <>
            <h2>
              {totalConnected === 0
                ? "Nenhuma câmera foi associada"
                : totalConnected ===
                    1
                  ? "1 câmera foi associada"
                  : `${totalConnected} câmeras foram associadas`}
            </h2>
            {missing > 0 ? (
              <p
                className={
                  discoveryStyles.hint
                }
              >
                Ainda faltam{" "}
                {missing}. Canais que
                devolvem a mesma
                imagem não entram como
                câmeras duplicadas.
              </p>
            ) : (
              <div
                className={
                  discoveryStyles.advancing
                }
                role="status"
              >
                <span
                  className={
                    discoveryStyles.miniSpinner
                  }
                  aria-hidden="true"
                />
                Tudo certo.
                Finalizando…
              </div>
            )}
          </>
        ) : (
          <>
            <h2>
              A busca não terminou
            </h2>
            <p
              className={
                discoveryStyles.failure
              }
            >
              {status.failureMessage ??
                "Não conseguimos concluir a busca nesta tentativa."}
            </p>
          </>
        )}

        {status.devices.length >
        0 ? (
          <ul
            className={
              discoveryStyles.deviceList
            }
          >
            {status.devices.map(
              (device) => (
                <li
                  key={
                    device.host
                  }
                  className={
                    discoveryStyles.device
                  }
                >
                  <div>
                    <strong>
                      {device.name ||
                        [
                          device.vendor,
                          device.model,
                        ]
                          .filter(
                            Boolean,
                          )
                          .join(" ") ||
                        "Câmera encontrada"}
                    </strong>
                    <span
                      className={
                        discoveryStyles.host
                      }
                    >
                      {
                        device.host
                      }
                    </span>
                  </div>
                  <span
                    className={
                      device.connected
                        ? discoveryStyles.badgeOk
                        : discoveryStyles.badgeFail
                    }
                  >
                    {device.connected
                      ? "Pronta"
                      : device.failureMessage ??
                        "Não conseguimos a imagem"}
                  </span>
                </li>
              ),
            )}
          </ul>
        ) : null}

        {status.status !== "completed" || missing > 0 ? (
          <>
            <p className={discoveryStyles.hint}>
              Confira o usuário e a senha ONVIF/RTSP. Você pode procurar
              novamente sem gerar outro código de conexão. As câmeras já
              associadas permanecem no local.
            </p>
            <div className={discoveryStyles.actions}>
              {totalConnected > 0 ? (
                <button
                  type="button"
                  className={discoveryStyles.primary}
                  onClick={() =>
                    onCompleted({
                      connected: status.connected,
                      alreadyConnected: status.alreadyConnected,
                    })
                  }
                >
                  Continuar com {totalConnected}{" "}
                  {totalConnected === 1 ? "câmera" : "câmeras"}
                </button>
              ) : null}
              <button
                type="button"
                className={totalConnected > 0 ? discoveryStyles.secondary : discoveryStyles.primary}
                onClick={onRetry}
              >
                Tentar novamente
              </button>
            </div>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <form
      action={formAction}
      className={`${discoveryStyles.form} ${discoveryStyles.embedded}`}
    >
      <input
        type="hidden"
        name="agent_id"
        value={agentId}
      />

      <p
        className={
          discoveryStyles.hint
        }
      >
        Informe o usuário e a senha
        usados nas câmeras. Este pedido
        será enviado somente ao Agent
        que acabou de ser conectado.
      </p>

      <div
        className={
          discoveryStyles.tip
        }
      >
        <strong>
          O local fica isolado
        </strong>
        <p>
          Agents de outros endereços
          da mesma empresa não recebem
          esta busca.
        </p>
      </div>

      <div
        className={
          discoveryStyles.embeddedFields
        }
      >
        <label
          className={
            discoveryStyles.field
          }
        >
          <span>
            Quantas câmeras existem
            neste local?
          </span>
          <input
            type="number"
            name="cameraCount"
            min={1}
            max={64}
            value={cameraCount}
            onChange={(event) => setCameraCount(event.target.value)}
            required
          />
        </label>

        <label
          className={
            discoveryStyles.field
          }
        >
          <span>
            Usuário das câmeras
          </span>
          <input
            type="text"
            name="username"
            autoComplete="off"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
          />
        </label>

        <label
          className={
            discoveryStyles.field
          }
        >
          <span>
            Senha das câmeras
          </span>
          <input
            type="password"
            name="password"
            autoComplete="off"
          />
        </label>
      </div>

      {state.status ===
      "error" ? (
        <p
          className={
            discoveryStyles.failure
          }
        >
          {state.message}
        </p>
      ) : null}

      <button
        type="submit"
        className={
          discoveryStyles.primary
        }
        disabled={pending}
      >
        {pending
          ? "Começando..."
          : "Procurar câmeras deste local"}
      </button>
    </form>
  );
}
