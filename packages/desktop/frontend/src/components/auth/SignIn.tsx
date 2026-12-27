import { AuthFlow } from './AuthFlow';
import { commitAuthProfile } from '@/utils/authStore';

/** The sign-in screen, storing the session it ends with. Loaded only by people who are not signed in. */
export function SignIn({ onAuthenticated }: { onAuthenticated: () => void }) {
	return <AuthFlow onAuthenticated={async (profile, operation) => {
		if ((await commitAuthProfile(profile, operation)).isCurrent()) onAuthenticated();
	}} />;
}
