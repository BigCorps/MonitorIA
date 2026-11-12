import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {AvisoRuleInput,getAvisoKind} from '../src/avisos/rule-catalog';
import {MonitoriaNotificationSchema,templateVariables} from '../src/avisos/gateway-notification-contract';

test('closing and probable-child have distinct honest labels and supported channels',()=>{
 const base={name:'Aviso da loja',cameraId:'all',cooldownMinutes:5,dailyLimit:1,monthlyCreditLimit:0};
 assert.equal(getAvisoKind('establishment_closed')?.label,'Loja fechou');
 assert.equal(getAvisoKind('probable_child')?.label,'Provável criança identificada');
 assert.ok(AvisoRuleInput.safeParse({...base,alertCode:'establishment_closed',channel:'whatsapp',monthlyCreditLimit:2}).success);
 assert.ok(AvisoRuleInput.safeParse({...base,alertCode:'probable_child',channel:'push'}).success);
 assert.ok(AvisoRuleInput.safeParse({...base,alertCode:'probable_child',channel:'whatsapp',monthlyCreditLimit:2}).success);
 assert.ok(!AvisoRuleInput.safeParse({...base,alertCode:'probable_child',channel:'sms',monthlyCreditLimit:2}).success);
 const fixture=JSON.parse(readFileSync('test/fixtures/monitoria-avisos-v1.json','utf8')).message;
 assert.equal(templateVariables(MonitoriaNotificationSchema.parse({...fixture,alertCode:'establishment_closed'})).body[0],'Loja fechou');
});
