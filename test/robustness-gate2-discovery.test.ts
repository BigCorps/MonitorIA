import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildDiscoveryReview,
  chooseReusableDiscoveryCamera,
  findUniqueStrongDiscoveryMatch,
  type DiscoveryInventoryCamera,
} from "../src/camera/discovery-review.js";

function camera(
  input: Partial<DiscoveryInventoryCamera> & Pick<DiscoveryInventoryCamera, "id" | "siteId" | "siteName" | "name">,
): DiscoveryInventoryCamera {
  return {
    description: null,
    status: "offline",
    pairingStatus: "paired",
    sourceKind: "live_camera",
    createdAt: "2026-10-01T12:00:00.000Z",
    lastSeenAt: null,
    setupNamedAt: "2026-10-01T12:10:00.000Z",
    mappings: [],
    ...input,
  };
}

test("reaproveita câmera órfã mesmo se pairing_status ainda ficou paired", () => {
  const existing = camera({
    id: "camera-old",
    siteId: "site-a",
    siteName: "Matriz",
    name: "Entrada principal",
    description: "Encontrada automaticamente pelo Agent · Hikvision DS-2CD",
    pairingStatus: "paired",
    mappings: [
      {
        agentId: "agent-old",
        agentSiteId: "site-a",
        agentName: "PC antigo",
        agentStatus: "disabled",
        enabled: true,
      },
    ],
  });

  const selected = chooseReusableDiscoveryCamera([existing], {
    name: "Entrada principal",
    vendor: "Hikvision",
    model: "DS-2CD",
  });

  assert.equal(selected?.id, "camera-old");
});

test("não considera reutilizável câmera de Agent ainda operacional", () => {
  const existing = camera({
    id: "camera-live",
    siteId: "site-a",
    siteName: "Matriz",
    name: "Entrada",
    mappings: [
      {
        agentId: "agent-live",
        agentSiteId: "site-a",
        agentName: "PC da loja",
        agentStatus: "online",
        enabled: true,
      },
    ],
  });

  assert.equal(
    chooseReusableDiscoveryCamera([existing], {
      name: "Entrada",
      vendor: null,
      model: null,
    }),
    null,
  );
});

test("match forte precisa ser único para não confundir câmeras do mesmo modelo", () => {
  const cameras = [
    camera({
      id: "a",
      siteId: "site-a",
      siteName: "Matriz",
      name: "Corredor 1",
      description: "Encontrada automaticamente pelo Agent · Intelbras VIP 1230",
    }),
    camera({
      id: "b",
      siteId: "site-a",
      siteName: "Matriz",
      name: "Corredor 2",
      description: "Encontrada automaticamente pelo Agent · Intelbras VIP 1230",
    }),
  ];

  assert.equal(
    findUniqueStrongDiscoveryMatch(cameras, {
      name: "Câmera",
      vendor: "Intelbras",
      model: "VIP 1230",
    }),
    null,
  );
});

test("revisão distingue nova, reaproveitada, outro Local e indisponível", () => {
  const cameras: DiscoveryInventoryCamera[] = [
    camera({
      id: "new",
      siteId: "site-a",
      siteName: "Matriz",
      name: "Entrada",
      createdAt: "2026-10-02T18:00:20.000Z",
      mappings: [
        {
          agentId: "agent-new",
          agentSiteId: "site-a",
          agentName: "PC Matriz",
          agentStatus: "online",
          enabled: true,
          createdAt: "2026-10-02T18:00:21.000Z",
          updatedAt: "2026-10-02T18:00:21.000Z",
        },
      ],
    }),
    camera({
      id: "reused",
      siteId: "site-a",
      siteName: "Matriz",
      name: "Estoque",
      description: "Encontrada automaticamente pelo Agent · Hikvision X1",
      createdAt: "2026-09-01T12:00:00.000Z",
      mappings: [
        {
          agentId: "agent-new",
          agentSiteId: "site-a",
          agentName: "PC Matriz",
          agentStatus: "online",
          enabled: true,
          createdAt: "2026-10-02T18:00:25.000Z",
          updatedAt: "2026-10-02T18:00:25.000Z",
        },
      ],
    }),
    camera({
      id: "other",
      siteId: "site-b",
      siteName: "Filial",
      name: "Caixa",
      description: "Encontrada automaticamente pelo Agent · Dahua IPC-10",
      mappings: [],
    }),
  ];

  const review = buildDiscoveryReview({
    runAgentId: "agent-new",
    runSiteId: "site-a",
    startedAt: "2026-10-02T18:00:00.000Z",
    finishedAt: "2026-10-02T18:01:00.000Z",
    alreadyConnected: 1,
    cameras,
    devices: [
      {
        host: "192.168.1.30",
        name: "Caixa",
        vendor: "Dahua",
        model: "IPC-10",
        connected: false,
        failureMessage: null,
      },
      {
        host: "192.168.1.31",
        name: "Desconhecida",
        vendor: null,
        model: null,
        connected: false,
        failureMessage: "Sem imagem",
      },
    ],
  });

  assert.equal(review.counts.new_camera, 1);
  assert.equal(review.counts.already_registered, 2);
  assert.equal(review.counts.linked_other_site, 1);
  assert.equal(review.counts.offline_unavailable, 1);
  assert.equal(review.hasConflicts, true);
});

test("contrato web/backend do Gate 2 não depende de mudança no Agent", async () => {
  const [route, actions, panel] = await Promise.all([
    readFile(new URL("../app/api/agent/cameras/discovered/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/cameras/discovery/actions.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/cameras/discovery/discovery-panel.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(route, /chooseReusableDiscoveryCamera/);
  assert.match(route, /camera_linked_other_site/);
  assert.match(route, /camera_already_registered/);
  assert.match(route, /mapping\.agentStatus === "disabled"/);
  assert.match(actions, /buildDiscoveryReview/);
  assert.match(panel, /Nova câmera/);
  assert.match(panel, /Já cadastrada/);
  assert.match(panel, /Outro Local/);
  assert.match(panel, /Possível duplicata/);
  assert.match(panel, /Limpeza assistida/);
  assert.match(panel, /Nada foi apagado/);

  // O Gate 2 mantém a promessa do produto: credenciais e RTSP continuam locais.
  assert.doesNotMatch(route, /rtspUrl|cameraHost|password/);
});


test("gravador Intelbras multicanal nunca cadastra os 16 canais sob um unico ID", () => {
  const channels = Array.from({ length: 16 }, (_, index) => index + 1);
  const inventory: DiscoveryInventoryCamera[] = [];
  for (const channel of channels) {
    const discovered = {
      name: `Intelbras ${channel}`,
      vendor: "Dahua",
      model: "MHDX_1016-C",
    };
    assert.equal(
      findUniqueStrongDiscoveryMatch(inventory, discovered),
      null,
      `O canal ${channel} não pode reutilizar o ID do canal anterior`,
    );
    inventory.push(camera({
      id: `cam-${channel}`,
      siteId: "via-norte",
      siteName: "Mercado",
      name: discovered.name,
      description: "Encontrada automaticamente pelo Agent · Dahua MHDX_1016-C",
      mappings: [{
        agentId: "agent-pdv", agentSiteId: "via-norte", agentName: "PC",
        agentStatus: "online", enabled: true,
      }],
    }));
  }
  const sameChannel = findUniqueStrongDiscoveryMatch(inventory, {
    name: "Intelbras 8",
    vendor: "Dahua",
    model: "MHDX_1016-C",
  });
  assert.equal(sameChannel?.camera.id, "cam-8", "repetir a busca deve reaproveitar o canal correto");
});

test("canal de DVR diferente não é correspondência forte mesmo com fabricante/modelo iguais", () => {
  const existing = camera({
    id: "dvr-channel-01",
    siteId: "via-norte",
    siteName: "Mercado",
    name: "Intelbras 1",
    description: "Encontrada automaticamente pelo Agent · Dahua MHDX_1016-C",
    mappings: [{
      agentId: "agent-pdv", agentSiteId: "via-norte", agentName: "PC",
      agentStatus: "online", enabled: true,
    }],
  });
  assert.equal(findUniqueStrongDiscoveryMatch([existing], {
    name: "Intelbras 2",
    vendor: "Dahua",
    model: "MHDX_1016-C",
  }), null);
  assert.equal(findUniqueStrongDiscoveryMatch([existing], {
    name: "Intelbras 1",
    vendor: "Dahua",
    model: "MHDX_1016-C",
  })?.camera.id, existing.id);
});

test("regressão Via Norte: canais numerados não reutilizam a câmera Intelbras sem número", () => {
  const generic = camera({
    id: "camera-intelbras-legada",
    siteId: "via-norte",
    siteName: "Supermercado",
    name: "Intelbras",
    description: "Encontrada automaticamente pelo Agent · Dahua MHDX_1016-C",
    mappings: [{
      agentId: "desktop-via-norte",
      agentSiteId: "via-norte",
      agentName: "DESKTOP-ST1RRR1",
      agentStatus: "online",
      enabled: true,
    }],
  });

  const inventory = [generic];
  for (let channel = 1; channel <= 16; channel++) {
    const signal = {
      name: `Intelbras ${channel}`,
      vendor: "Dahua",
      model: "MHDX_1016-C",
    };
    assert.equal(
      findUniqueStrongDiscoveryMatch(inventory, signal),
      null,
      `Canal ${channel} não pode herdar o ID do cadastro Intelbras genérico`,
    );
    inventory.push(camera({
      id: `intelbras-channel-${channel}`,
      siteId: "via-norte",
      siteName: "Supermercado",
      name: signal.name,
      description: generic.description,
      mappings: generic.mappings,
    }));
    assert.equal(
      findUniqueStrongDiscoveryMatch(inventory, signal)?.camera.id,
      `intelbras-channel-${channel}`,
      "Repetir a busca deve reconhecer apenas o mesmo canal",
    );
  }
});

test("não reaproveita câmera órfã genérica para um canal numerado do mesmo DVR", () => {
  const orphan = camera({
    id: "generic-orphan",
    siteId: "via-norte",
    siteName: "Supermercado",
    name: "Intelbras",
    description: "Dahua MHDX_1016-C",
    mappings: [],
  });
  assert.equal(chooseReusableDiscoveryCamera([orphan], {
    name: "Intelbras 12",
    vendor: "Dahua",
    model: "MHDX_1016-C",
  }), null);
  assert.equal(findUniqueStrongDiscoveryMatch([orphan], {
    name: "Intelbras",
    vendor: "Dahua",
    model: "MHDX_1016-C",
  })?.camera.id, orphan.id, "O mesmo aparelho sem número mantém sua compatibilidade");
});

test("busca móvel permite conferir resultado concluído sem repetir varredura", async () => {
  const panel = await readFile(
    new URL("../app/dashboard/cameras/discovery/discovery-panel.tsx", import.meta.url), "utf8",
  );
  assert.match(panel, /Atualizar resultado/);
  assert.match(panel, /setStatus\(await getDiscoveryStatusAction\(current\)\)/);
  assert.match(panel, /Parar a busca/);
});
