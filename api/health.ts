import { handleHealth } from '../src/handlers';
export async function GET() { return handleHealth(); }
