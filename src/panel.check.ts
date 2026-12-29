// `orca plugin check` renders the panel once per scenario, with the real worker on a fresh host.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {},
  named: { settings: { displayName: 'Dev (laptop)' } }
})
