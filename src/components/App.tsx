import GameCanvas from './GameCanvas';
import './App.css';

const App = () => (
  <div className="app">
    <h1 className="app__title">Bolts &amp; Volts</h1>
    <div className="app__stage">
      <GameCanvas />
    </div>
    <p className="app__footer">Powered by C++, WebAssembly, React, and WebGL2</p>
  </div>
);

export default App;
