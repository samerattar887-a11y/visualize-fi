
import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Data is considered fresh for 5 minutes.
      // This prevents immediate refetching when navigating back and forth.
      staleTime: 1000 * 60 * 5, 
      
      // Keep data in cache for 30 minutes
      gcTime: 1000 * 60 * 30,
      
      // Retry failed requests once
      retry: 1,
      
      // CRITICAL: Disable refetching on window focus/mount to prevent UI freezes
      // When the user switches tabs or clicks around, we don't want to freeze the UI fetching data.
      refetchOnWindowFocus: false,
      refetchOnMount: false,
      refetchOnReconnect: false,
    },
    mutations: {
        // Prevent mutations from retrying automatically on error, show error immediately
        retry: 0
    }
  },
});
