import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

const __dirname = dirname(fileURLToPath(import.meta.url));
const isAmoListed = process.env.KUMOYOMI_AMO_LISTED === '1';
const CHROME_MANIFEST_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA1RjvB2MwPGOJ/zXdrqDT1qF5KC0BIAAdkh3XzJOY1Fkftt1VcpbdquwA5p+d3H39S8stZ1et7YM+ro6GYLheU2SqlDMCToLqZcCjqIOGrWQk9ExpVr1ivOlF3s38WlRnIZGPNUL3Pz6nHrt3RVY0MqOdqRJ3nmVF1/DND3NmFmJog6BkOqCWlEEcnZKu9Xt8vvoGDXPRwtUt2AXfE0TdlQG1WQ4tUTJ843F0PBABbK18CV5hmpz3kyK0MhsG6Q5Ewk+H75NSflENQhFhKIVd+McPhPhujUTEW70kXY0NdzFhQW+HisL+6MLe6zulZB5MnVSdPhPYedOWdJJDg62RJwIDAQAB';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifestVersion: 3,
  // Mozilla needs only the browser extension sources to reproduce its build.
  zip: {
    excludeSources: ['**/*.bk.zip', '**/*.p12', '**/*.jks', '**/*.keystore'],
  },
  vite: (env) => ({
    plugins: [tailwindcss()],
    ...(env.browser === 'firefox'
      ? {
          resolve: {
            alias: {
              linkedom: resolve(__dirname, 'src/core/parser/linkedomStub.ts'),
            },
          },
        }
      : {}),
  }),
  manifest: ({ browser }) => ({
    name: 'KumoYomi',
    short_name: 'KumoYomi',
    description:
      '100% local decentralized manga reader and aggregator powered by external JSON source repositories.',
    version: '0.6.1',
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'Open KumoYomi',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        128: 'icon/128.png',
      },
    },
    permissions: [
      'storage',
      'unlimitedStorage',
      'alarms',
      'notifications',
      'identity',
      'scripting',
      'tabs',
      ...(browser === 'firefox' ? ['tabHide'] : []),
      'declarativeNetRequestWithHostAccess',
    ],
    ...(isAmoListed
      ? { optional_host_permissions: ['http://*/*', 'https://*/*'] }
      : { host_permissions: ['http://*/*', 'https://*/*'] }),
    ...(browser !== 'firefox' ? { key: CHROME_MANIFEST_PUBLIC_KEY } : {}),
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'kumoyomi@kumoyomi.app',
              strict_min_version: '140.0',
              data_collection_permissions: {
                required: ['none'],
              },
            },
            gecko_android: {
              strict_min_version: '142.0',
            },
          },
        }
      : {}),
  }),
});
