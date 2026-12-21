import { App } from '@modelcontextprotocol/ext-apps';
import { createRoot } from 'react-dom/client';
import { SprintBoardApp } from './app.js';
import { SprintBoardController } from './controller.js';

// Entry of the single-file View. It holds no board data: the host sends the
// tool result after the handshake.
const app = new App({ name: 'unisoul-sprint-board', version: '1.0.0' }, {}, { autoResize: true });
const controller = new SprintBoardController(app);
const root = document.getElementById('root');
if (root) createRoot(root).render(<SprintBoardApp controller={controller} />);
void controller.start();
