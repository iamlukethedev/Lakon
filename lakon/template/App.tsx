import { withServerAddress } from './src/lakon/address';
import App from './src/lakon/generated/_app';

// In a release build with no server address, or an unsafe one, this shows why instead.
export default withServerAddress(App);
