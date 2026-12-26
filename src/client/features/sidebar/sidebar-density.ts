import { createContext, useContext } from 'react';

/** How densely the sidebar draws its rows: compact for mouse desktops, touch for drawers on tablets. */
export type SidebarDensity = 'compact' | 'touch';

export const SidebarDensityContext = createContext<SidebarDensity>('compact');

export function useSidebarDensity(): SidebarDensity {
  return useContext(SidebarDensityContext);
}
