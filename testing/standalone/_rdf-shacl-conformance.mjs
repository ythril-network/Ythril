/**
 * What the tests that hold a space's exported data to its exported shapes share: the model quads of both as RDF/JS terms, and the SHACL
 * validator's results (`rdf-validate-shacl`) for the data against the shapes.
 *
 * ## What it prevents
 *
 * A second hand-written conversion of the model's terms into RDF/JS in each test (a literal's direction split, a list into `rdf:first` and
 * `rdf:rest`), each free to differ from the other and from the one the server converts by. The shapes and the data are the export's own quads.
 */
import { DataFactory } from 'n3';
import datasetFactory from '@rdfjs/dataset';
import SHACLValidator from 'rdf-validate-shacl';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const { namedNode, literal, blankNode, quad } = DataFactory;

/** The RDF/JS quads of model `quads` (lists unrolled into their chains; a literal's direction split off its tag). */
export function rdfJsQuads(quads) {
  const out = [];
  let lists = 0;
  const term = (t) => {
    switch (t.kind) {
      case 'iri': return namedNode(t.value);
      case 'blank': return blankNode(`m${t.id}`);
      case 'literal': {
        if (t.language !== undefined) {
          const [language, direction] = t.language.split('--');
          return literal(t.value, direction ? { language, direction } : language);
        }
        return t.datatype === undefined ? literal(t.value) : literal(t.value, namedNode(t.datatype));
      }
      case 'list': {
        if (t.items.length === 0) return namedNode(`${RDF}nil`);
        const nodes = t.items.map(() => blankNode(`list${lists++}`));
        t.items.forEach((item, i) => {
          out.push(quad(nodes[i], namedNode(`${RDF}first`), term(item)));
          out.push(quad(nodes[i], namedNode(`${RDF}rest`), i + 1 < nodes.length ? nodes[i + 1] : namedNode(`${RDF}nil`)));
        });
        return nodes[0];
      }
      default: throw new Error(`a ${t.kind} is not in these graphs`);
    }
  };
  for (const q of quads) out.push(quad(term(q.subject), term(q.predicate), term(q.object)));
  return out;
}

/** The validation results of `dataQuads` against `shapeQuads`, each as `focusNode|constraintComponent`. */
export async function shaclResults(shapeQuads, dataQuads) {
  const shapes = datasetFactory.dataset(rdfJsQuads(shapeQuads));
  const data = datasetFactory.dataset(rdfJsQuads(dataQuads));
  const report = await new SHACLValidator(shapes).validate(data);
  return report.results.map(r => `${r.focusNode?.value}|${r.sourceConstraintComponent?.value}`);
}
