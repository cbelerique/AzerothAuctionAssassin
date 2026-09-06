const assert = require("node:assert/strict")

const { shouldSendTelegramForRun } = require("../node-ui/notification-policy")

assert.equal(
  shouldSendTelegramForRun(true, { vendorOnly: true }),
  false,
  "the one-time Run Vendor Scan action must stay in-app"
)
assert.equal(
  shouldSendTelegramForRun(true, { vendorOnly: false }),
  true,
  "Start Alerts must honor the enabled Telegram setting"
)
assert.equal(
  shouldSendTelegramForRun(false, { vendorOnly: false }),
  false,
  "Start Alerts must honor the disabled Telegram setting"
)

console.log("notification-policy tests passed")
