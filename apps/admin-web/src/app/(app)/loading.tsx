import { LoadingState } from '@/components/ui';

/**
 * Shown inside the staff shell while a screen's reads are in flight, so the
 * menu paints and can be used before the API has answered.
 */
export default function Loading() {
  return <LoadingState />;
}
