/* eslint-env node */

const { parentPort, workerData } = require("node:worker_threads")
const megaAlerts = require("./mega-alerts")

megaAlerts.reset?.()
megaAlerts.setPaths?.(workerData.dataDir, workerData.staticDir)
megaAlerts.setLogCallback?.((line) =>
  parentPort.postMessage({ type: "log", line })
)
megaAlerts.setStopCallback?.(() => parentPort.postMessage({ type: "stopped" }))
megaAlerts.setAlertEmbedCallback?.((embed) =>
  parentPort.postMessage({ type: "alert-embed", embed })
)
megaAlerts.setRealmUpdateCallback?.((update) =>
  parentPort.postMessage({ type: "realm-update", update })
)

parentPort.on("message", (message) => {
  if (message?.type === "stop") megaAlerts.requestStop?.()
})

megaAlerts
  .main(workerData.options || {})
  .then(() => {
    parentPort.postMessage({ type: "complete" })
    parentPort.close()
  })
  .catch((error) => {
    parentPort.postMessage({
      type: "error",
      error: error?.message || String(error),
      stack: error?.stack || "",
    })
    parentPort.close()
  })
