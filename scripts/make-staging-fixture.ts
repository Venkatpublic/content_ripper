/**
 * Builds a realistic staging fixture corpus from content actually observed on
 * stg-rbi.webc.in this session, so the matcher can be validated before the real
 * CDP staging crawl is run on the user's VPN machine.
 * Key realism: the BFS block is MISSING its 3rd sentence (the real discrepancy),
 * the Preamble is verbatim, and there's a staging-only "added" block.
 */
import { buildBlocks } from '../src/extract/walker.js';
import type { IRNode } from '../src/extract/ir.js';
import { initBlocksFile, appendBlocks } from '../src/corpus/writeArtifacts.js';

const runDir = process.argv[2] || 'output/test-aboutus';

// Each entry: [pageId, url, IRNode[]]
const pages: Array<[string, string, IRNode[]]> = [
  [
    'staging-about-us',
    'https://stg-rbi.webc.in/about-us',
    [
      { t: 'heading', level: 2, text: 'About RBI' },
      { t: 'para', text: 'The Reserve Bank of India was established on April 1, 1935 in accordance with the provisions of the Reserve Bank of India Act, 1934.' },
      { t: 'para', text: 'The Central Office of the Reserve Bank was initially established in Kolkata but was permanently moved to Mumbai in 1937. The Central Office is where the Governor sits and where policies are formulated.' },
      { t: 'para', text: 'Though originally privately owned, since nationalisation in 1949, the Reserve Bank is fully owned by the Government of India.' },
      { t: 'heading', level: 2, text: 'Preamble' },
      { t: 'para', text: '"to regulate the issue of Bank notes and keeping of reserves with a view to securing monetary stability in India and generally to operate the currency and credit system of the country to its advantage; to have a modern monetary policy framework to meet the challenge of an increasingly complex economy, to maintain price stability while keeping in mind the objective of growth."' },
    ],
  ],
  [
    'staging-central-board',
    'https://stg-rbi.webc.in/about-us/central-board',
    [
      { t: 'heading', level: 2, text: 'Central Board' },
      { t: 'para', text: "The Reserve Bank's affairs are governed by a central board of directors. The board is appointed by the Government of India in keeping with the Reserve Bank of India Act." },
      { t: 'heading', level: 3, text: 'Board for Financial Supervision' },
      // NOTE: the real staging DROPS the sentence "The BFS exercises integrated supervision over commercial banks, financial institutions and non-banking financial intermediaries."
      { t: 'para', text: 'The Board for Financial Supervision (BFS) was constituted in November 1994 as a committee of the Central Board of Directors of the Reserve Bank of India under the Reserve Bank of India (Board for Financial Supervision) Regulations, 1994.' },
      { t: 'para', text: 'The BFS was set up to strengthen supervision and surveillance over the financial system and providing sharper focus to supervisory policy and skills.' },
      { t: 'para', text: 'The Department of Supervision assists and provides secretarial support to the BFS.' },
      // a genuinely CHANGED fact (number): staging says four years -> "five years" (planted to test 'changed')
      { t: 'para', text: 'Members are appointed / nominated for a period of five years.' },
      // a staging-ONLY block (added in redesign)
      { t: 'para', text: 'Download the organisation chart and board committee calendar from the resources section.' },
    ],
  ],
];

const blocksFile = initBlocksFile(runDir, 'staging');
let total = 0;
for (const [pageId, url, ir] of pages) {
  const blocks = buildBlocks(ir, { site: 'staging', sourceUrl: url, pageId });
  appendBlocks(blocksFile, blocks);
  total += blocks.length;
}
process.stdout.write(`staging fixture: ${total} blocks -> ${blocksFile}\n`);
