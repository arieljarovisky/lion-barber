/// <reference types="vite/client" />
import { createRoot } from 'react-dom/client';
import './demo.css';
import logo from '../public/android-chrome-192x192.png?inline';
import { claudeModel, claudeVoice } from '../src/whatsappDemo/claudePage';
import { sampleSource } from '../src/whatsappDemo/sampleSource';
import WhatsAppBookingDemo from '../src/whatsappDemo/WhatsAppBookingDemo';

const ask = claudeModel();

createRoot(document.getElementById('root')!).render(
  <WhatsAppBookingDemo
    source={sampleSource}
    sourceNote="Los horarios son de ejemplo."
    logoUrl={logo}
    ask={ask}
    loadVoice={claudeVoice}
  />
);
