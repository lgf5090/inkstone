export * from './inknote-engine-types'
export * from './inknote-engine-support'


import { InknoteEngineDrawing } from './inknote-engine-drawing'

export class InknoteEngineImpl extends InknoteEngineDrawing {
}

export function createInknoteEngine(): InknoteEngineImpl {
  return new InknoteEngineImpl()
}

