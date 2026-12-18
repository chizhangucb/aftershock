import { NoDatabase } from '@/components/NoDatabase';

/** An address the app does not have. The single page lives at "/"; its screens are the part after the "#". */
export default function NotFound() {
  return <NoDatabase reason="There is no page at this address. AfterShock is one page: go to the start and pick a screen there." link={{ href: '/', text: 'Go to AfterShock' }} />;
}
