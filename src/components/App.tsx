import { readEditRequest } from '../lib/editMode';
import GameCanvas from './GameCanvas';
import './App.css';

// The level editor takes the whole window (no title or footer).
const editing = readEditRequest(window.location.search).edit;

const App = () => (
  <div className={editing ? 'app app--editor' : 'app'}>
    <h1 className="app__title">Bolts &amp; Volts</h1>
    <div className="app__stage">
      <GameCanvas />
    </div>
    <p className="app__footer">Powered by C++, WebAssembly, React, and WebGL2</p>
  </div>
);

export default App;
