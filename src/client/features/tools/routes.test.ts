/**
 * The Tools address is the source of truth for which module opens.
 *
 * A module chosen in this browser was persisted and replayed even for `/tools/qrcode`, so a bookmark
 * opened Short Links. These cases pin the path-to-module reading and the path the sidebar links with.
 */
import { describe, expect, it } from 'vitest'
import {
  addressViewFromSearch,
  calculatorViewFromSearch,
  idPhotoPathForView,
  idPhotoViewFromSearch,
  networkPanelPathForView,
  networkPanelViewFromSearch,
  toolsPathForSubmodule,
  toolsSubmoduleFromPath,
} from './store'
import { promptOptimizerViewFromSearch } from './prompt-optimizer/store'

describe('tools submodule routing', () => {
  it('reads the module a deep address names', () => {
    expect(toolsSubmoduleFromPath('/tools/password')).toBe('password')
    expect(toolsSubmoduleFromPath('/tools/qrcode/story')).toBe('qrcode')
    expect(toolsSubmoduleFromPath('/tools/calculator?view=graph')).toBe('calculator')
    expect(toolsSubmoduleFromPath('/tools/shortlinks')).toBe('shortlinks')
    expect(toolsSubmoduleFromPath('/tools/address?view=favorites')).toBe('address')
  })

  it('leaves the bare tools address to the remembered module', () => {
    expect(toolsSubmoduleFromPath('/tools')).toBeNull()
    expect(toolsSubmoduleFromPath('/tools/')).toBeNull()
    expect(toolsSubmoduleFromPath('/tools/not-a-module')).toBeNull()
  })

  it('links every module back with the address it can be read from', () => {
    for (const submodule of ['password', 'qrcode', 'id_photo', 'color', 'shortlinks', 'calculator', 'compare', 'network_panel', 'prompt_optimizer', 'address'] as const) {
      expect(toolsSubmoduleFromPath(toolsPathForSubmodule(submodule))).toBe(submodule)
    }
  })
})

describe('prompt optimizer view routing', () => {
  it('reads the view a prompt optimizer query names', () => {
    expect(promptOptimizerViewFromSearch('?view=favorites')).toBe('favorites')
    expect(promptOptimizerViewFromSearch('?view=pro_multi')).toBe('pro_multi')
    expect(promptOptimizerViewFromSearch('?view=not-a-view')).toBeNull()
    expect(promptOptimizerViewFromSearch('')).toBeNull()
  })
})

describe('address view routing', () => {
  it('reads the view an address query names', () => {
    expect(addressViewFromSearch('?view=favorites')).toBe('favorites')
    expect(addressViewFromSearch('?view=batch')).toBe('batch')
    expect(addressViewFromSearch('?view=not-a-view')).toBeNull()
    expect(addressViewFromSearch('')).toBeNull()
  })
})

describe('calculator view routing', () => {
  it('reads the view a calculator query names', () => {
    expect(calculatorViewFromSearch('?view=textcalc')).toBe('textcalc')
    expect(calculatorViewFromSearch('?view=kinship')).toBe('kinship')
    expect(calculatorViewFromSearch('?view=not-a-view')).toBeNull()
    expect(calculatorViewFromSearch('')).toBeNull()
  })
})

describe('id photo view routing', () => {
  it('reads the view an id photo query names', () => {
    expect(idPhotoViewFromSearch('?view=history')).toBe('history')
    expect(idPhotoViewFromSearch('?view=compliance')).toBe('compliance')
    expect(idPhotoViewFromSearch('?view=not-a-view')).toBeNull()
    expect(idPhotoViewFromSearch('')).toBeNull()
  })

  it('links a view with a shareable address', () => {
    expect(idPhotoPathForView('history')).toBe('/tools/id_photo?view=history')
    expect(toolsSubmoduleFromPath(idPhotoPathForView('print'))).toBe('id_photo')
  })
})

describe('network panel view routing', () => {
  it('reads the view a network panel query names and builds its deep link', () => {
    expect(networkPanelViewFromSearch('?view=history')).toBe('history')
    expect(networkPanelViewFromSearch('?view=settings')).toBe('settings')
    expect(networkPanelViewFromSearch('?view=not-a-view')).toBeNull()
    expect(networkPanelViewFromSearch('')).toBeNull()
    expect(networkPanelPathForView('speed')).toBe('/tools/network_panel?view=speed')
  })
})