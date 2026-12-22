/**
 * main.js
 *
 * Bootstraps Vuetify and other plugins then mounts the App`
 */

// Plugins
import { registerPlugins } from '@/plugins'

// Components
import App from './App.vue'

// Composables
import { createApp } from 'vue'

// Styles
import 'unfonts.css'

const app = createApp(App)

registerPlugins(app)

app.mount('#app')

// DJ sync (src/dj-sync.js): inside the HYG Suite app, or in a browser when asked for
import('./dj-sync.js').then(m => m.attachDjSync()).catch(err => console.warn('[dj-sync]', err))

// Claude's tools (src/suite-agent.js): inside the HYG Suite app only
import('./suite-agent.js').then(m => m.attachSuiteAgent()).catch(err => console.warn('[suite-agent]', err))
