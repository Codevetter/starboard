import type { Metadata } from 'next';
import { getToolDefinition, listPublicToolDefinitions } from '@/lib/repo-tools';

// Repository evidence and session state are fetched by the client. These
// build-time pages contain only the public tool identity and the shared UI.
export function generateStaticParams() {
  return listPublicToolDefinitions().map(({ key }) => ({ toolKey: key }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ toolKey: string }>;
}): Promise<Metadata> {
  const { toolKey } = await params;
  const tool = getToolDefinition(toolKey);
  return {
    title: tool?.name ?? toolKey,
    description: `Public repository evidence for ${tool?.name ?? toolKey}`,
    alternates: { canonical: `/tools/${encodeURIComponent(tool?.key ?? toolKey)}` },
  };
}
export default function ToolLayout({ children }: { children: React.ReactNode }) {
  return children;
}
