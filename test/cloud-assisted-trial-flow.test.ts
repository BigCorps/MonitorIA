import test from 'node:test';
import { assistedDb } from './support/cloud-assisted-db';
import { trialFlowFixture } from './support/cloud-trial-flow';
import { cloudTrialCases, cloudMfaCases, cloudLocalCases } from './support/cloud-trial-cases';
test('cloud: actual 24h and 60min trial RPCs require current MFA/readiness/confirmation and preserve identity on conversion', async () => {
 const db=await assistedDb();try {await db.exec(trialFlowFixture);await db.exec(cloudTrialCases);await db.exec(cloudMfaCases);await db.exec(cloudLocalCases);}finally{await db.close();}
});
