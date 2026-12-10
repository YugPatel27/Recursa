import { handleClarify } from '../src/handlers';
export async function POST(request: Request) { return handleClarify(request); }
