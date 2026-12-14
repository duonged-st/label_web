import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const segmentationQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Revalidate on project entry, never in the middle of an editing session.
      staleTime: 0,
      // Let fetch resolve or fail even when the browser reports an offline LAN.
      networkMode: 'always',
      gcTime: 1000 * 60 * 30,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false
    }
  }
});

export function SegmentationQueryProvider({ children }) {
  return (
    <QueryClientProvider client={segmentationQueryClient}>
      {children}
    </QueryClientProvider>
  );
}
