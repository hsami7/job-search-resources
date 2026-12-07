import './helpers.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { documentName } from '../server/agents/sender.js';
import { disposition } from '../server/http.js';

test('downloads are named after you and the language, accents and Arabic included', () => {
  assert.equal(documentName('Sami Test', 'CV', 'fr'), 'Sami_Test_CV_FR.pdf');
  assert.equal(documentName('', 'CV', 'en'), 'CV_EN.pdf');
  assert.equal(documentName('Zoé "../" Ben', 'Letter', 'en'), 'Zoé_Ben_Letter_EN.pdf');
  for (const name of ['Zoé_CV_FR.pdf', 'سامي_CV_EN.pdf']) {
    const header = disposition('attachment', name);
    assert.doesNotThrow(() => http.validateHeaderValue('content-disposition', header));
    assert.equal(decodeURIComponent(header.split("UTF-8''")[1]), name);
  }
});
