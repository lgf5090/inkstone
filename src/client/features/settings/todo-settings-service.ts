/**
 * The to-do settings page's data: the reminder schedule and the two import routes.
 *
 * The digest is an assistant automation whose kind only this page creates, so the five automation
 * calls are named for the one thing the page does with them rather than for the generic route.
 */
import { api } from '../../lib/api'

export const todoSettingsService = {
  loadSettings: api.assistant.settings,
  saveSettings: api.assistant.saveSettings,
  listAutomations: api.assistant.automations,
  createAutomation: api.assistant.createAutomation,
  updateAutomation: api.assistant.updateAutomation,
  importCsv: api.todos.importCsv,
  importJson: api.todos.importJson,
}
