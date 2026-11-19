import type {NextRequest} from 'next/server';
import {POST as ingest} from '@/app/api/agent/pdv/sequences/route';
export const runtime='nodejs';export const dynamic='force-dynamic';export const maxDuration=120;
/** Shared ingress consumes Ed25519 nonce once. Camera path is additionally bound to body. */
export async function POST(request:NextRequest){return ingest(request);}
