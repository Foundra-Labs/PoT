'use client';
import { useEffect } from 'react';
import { recordScreen } from '../lib/proof/browser-activity.mjs';
export default function AnalyticsScreen({page}:{page:string}){
  useEffect(()=>{recordScreen(page);},[page]);
  return null;
}
