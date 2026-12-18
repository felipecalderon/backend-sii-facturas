import {
  SiiEnvironment,
  SiiSendParams,
  SiiSendResult,
  SiiQueryStatusParams,
  SiiSendStatusResult,
  SiiDteStatusData,
  SiiDteStatusResult
} from '../values/sii-domain.types.js';

export interface SiiGateway {
  getSeed(env: SiiEnvironment): Promise<string>;
  getToken(signedSeedXml: string, env: SiiEnvironment): Promise<string>;
  sendDte(params: SiiSendParams): Promise<SiiSendResult>;
  querySendStatus(params: SiiQueryStatusParams): Promise<SiiSendStatusResult>;
}

export interface SiiDteStatusGateway {
  queryDteStatus(params: SiiDteStatusData & { token: string; env?: SiiEnvironment }): Promise<SiiDteStatusResult>;
}

export const SII_GATEWAY_TOKEN = 'SII_GATEWAY';
