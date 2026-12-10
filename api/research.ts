import { handleResearch } from '../src/handlers';
export async function POST(request: Request) { return handleResearch(request); }
