import { LLM, SearchProvider, Source } from './types';
import { tokens } from './evaluator';

/** Offline search over a tiny in-memory corpus. Used by tests and `--offline` demos. Costs nothing, needs no network. */
export class MockSearch implements SearchProvider {
  name = 'mock'; calls: string[] = [];
  constructor(private corpus: Source[]) {}
  async search(q: string, n: number): Promise<Source[]> {
    this.calls.push(q);
    const qt = tokens(q);
    return this.corpus
      .map(d => ({ d, s: [...qt].filter(t => tokens(`${d.title} ${d.snippet}`).has(t)).length }))
      .filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, n).map(x => x.d);
  }
}

export class ScriptedLLM implements LLM {
  name = 'scripted'; prompts: string[] = [];
  constructor(private handler: (prompt: string) => string | Promise<string>) {}
  async complete(prompt: string): Promise<string> { this.prompts.push(prompt); return this.handler(prompt); }
}

const d = (title: string, snippet: string, slug: string, date: string): Source =>
  ({ title, snippet, url: `https://example.org/${slug}`, provider: 'mock', date });

export const DEMO_CORPUS: Source[] = [
  d('Vector database overview', 'A vector database stores embeddings and supports similarity search. It is a core component of RAG systems.', 'vdb-overview', '2025-03-01'),
  d('HNSW index explained', 'HNSW is a graph-based approximate nearest neighbour index used by many vector databases. It trades memory for speed.', 'hnsw', '2024-11-12'),
  d('pgvector for PostgreSQL', 'pgvector adds vector similarity search to PostgreSQL so teams can avoid running a separate vector database.', 'pgvector', '2025-06-20'),
  d('Vector database benchmark results', 'Benchmarks compare recall and latency across vector databases on millions of embeddings.', 'bench', '2025-01-15'),
  d('Criticism of dedicated vector databases', 'Critics argue dedicated vector databases add cost and operational complexity for small RAG workloads.', 'criticism', '2025-04-02'),
  d('Alternatives to dedicated vector databases', 'Alternatives include pgvector, search engines with vector support, and in-memory indexes for RAG.', 'alternatives', '2025-05-09'),
  d('Retrieval-augmented generation basics', 'RAG retrieves relevant documents and passes them to a language model to ground its answers.', 'rag-basics', '2024-08-30'),
];
