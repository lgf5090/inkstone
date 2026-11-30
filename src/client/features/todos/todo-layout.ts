export function todoSidebarVisible({ wide, sidebarOpen, assistantDockOpen, roomy }: {
  wide: boolean
  sidebarOpen: boolean
  assistantDockOpen: boolean
  roomy: boolean
}): boolean {
  return wide && sidebarOpen && !(assistantDockOpen && !roomy)
}
