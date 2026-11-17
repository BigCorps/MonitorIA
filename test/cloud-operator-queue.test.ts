import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cloudOperatorStateLabel,
  summarizeCloudOperatorQueue,
} from "../src/cloud-assisted/operator-queue";

test("normaliza estados esperados da fila sem ecoar estados arbitrários", () => {
  assert.equal(cloudOperatorStateLabel("aguardando"), "Aguardando atendimento");
  assert.equal(cloudOperatorStateLabel("conectando"), "Preparando conexão");
  assert.equal(cloudOperatorStateLabel("pronto"), "Conexão pronta");
  assert.equal(cloudOperatorStateLabel("admin-override-secret"), "Estado não identificado");
});

test("resume pedidos sem marcar desconhecidos como prontos", () => {
  assert.deepEqual(
    summarizeCloudOperatorQueue([
      { state: "aguardando" },
      { state: "diagnosticando" },
      { state: "conectando" },
      { state: "validando" },
      { state: "pronto" },
      { state: "incompativel" },
      { state: "unexpected" },
    ]),
    { total: 7, pending: 1, inProgress: 3, ready: 1, closed: 2 },
  );
});
