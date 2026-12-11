import { handleCode } from '../src/handlers';
export async function POST(request: Request) { return handleCode(request); }
