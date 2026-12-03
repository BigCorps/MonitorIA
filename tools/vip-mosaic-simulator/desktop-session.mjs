/** Loopback presentation of local capture and installation status. */
export function createDesktopSession(openInstallation, clock = Date.now) {
  let paired = false;
  let connection = "checking";
  let nextCheckAt = 0;
  let inFlight;
  let pairingEpoch = 0;

  return {
    markPaired() {
      pairingEpoch++;
      paired = true;
      connection = "connected";
      nextCheckAt = clock() + 15_000;
    },
    read(capture, monitor, transport) {
      if (!transport && !inFlight && clock() >= nextCheckAt) {
        const epoch = pairingEpoch;
        nextCheckAt = clock() + 15_000;
        inFlight = (async () => {
          try {
            const installed = await openInstallation();
            const enrolled = await installed.pairingStatus();
            if (epoch !== pairingEpoch) return;
            paired = enrolled;
            connection = enrolled ? "connected" : "unpaired";
          } catch {
            if (epoch !== pairingEpoch) return;
            connection = "unavailable";
          }
        })().finally(() => { inFlight = undefined; });
      }

      const fresh = capture?.ready && capture.capturedAtMs !== null &&
        clock() >= capture.capturedAtMs && clock() - capture.capturedAtMs <= 5_000;
      return {
        capture: fresh ? "available" : capture?.selecting ? "waiting" : "unavailable",
        paired,
        connection,
        ...transport,
        monitoring: !!(fresh && monitor?.observing && !monitor.revoked && !monitor.reconfirm),
      };
    },
  };
}
