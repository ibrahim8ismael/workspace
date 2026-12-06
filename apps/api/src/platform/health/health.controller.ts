import { Controller, Get, Header } from '@nestjs/common';
import type { LivenessResponse } from '@gather/contracts';
import { Public } from '../../modules/identity/security/guards.js';

@Controller('health')
export class HealthController {
  /** Process liveness only: this does not report infrastructure readiness. */
  @Public()
  @Get('live')
  @Header('Cache-Control', 'no-store')
  live(): LivenessResponse {
    const configuredReleaseSha = process.env.GATHER_RELEASE_SHA;
    const releaseSha =
      configuredReleaseSha && /^[0-9a-f]{40}$/.test(configuredReleaseSha)
        ? configuredReleaseSha
        : undefined;
    const deployEnv = process.env.GATHER_DEPLOY_ENV;
    return {
      status: 'ok',
      service: 'api',
      ...(releaseSha && { releaseSha }),
      ...(deployEnv === 'test' || deployEnv === 'production' ? { deployEnv } : {}),
    };
  }
}
