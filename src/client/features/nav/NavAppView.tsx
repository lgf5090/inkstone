import { NavHeader } from './NavHeader'
import { NavStatusBanners } from './NavStatusBanners'
import { NavBulkBar } from './NavBulkBar'
import { NavSidebar } from './NavSidebar'
import { NavResults } from './NavResults'
import { NavModals } from './NavModals'

export function NavAppView() {
  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]" data-nav-app="">
      <NavHeader />
      <NavStatusBanners />
      <NavBulkBar />
      <div className="flex min-h-0 flex-1">
        <NavSidebar />
        <NavResults />
      </div>
      <NavModals />
    </div>
  )
}