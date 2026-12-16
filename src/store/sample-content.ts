/**
 * The document the app opens with: RDF 1.2 Turtle about the app itself, small
 * enough to read at a glance, showing the 1.2 features a newcomer meets first.
 * It has the VERSION line, written without a dot as in the spec, and an
 * annotation with a named reifier. It reifies a triple without asserting it,
 * and has blank nodes written `[ ]`, `[]` and `_:label`. Every line must parse
 * cleanly: `rdf-parser.test.ts` checks that.
 */
export const SAMPLE_CONTENT = `# RDF 1.2 Turtle about the app you are using.
# Change it or replace it: the diagram follows.
# VERSION and PREFIX in this form take no dot.
VERSION "1.2"
PREFIX rdfs:   <http://www.w3.org/2000/01/rdf-schema#>
PREFIX schema: <https://schema.org/>
PREFIX gh:     <https://github.com/pwin/>
PREFIX tev:    <https://semantechs.co.uk/turtle-editor-viewer/#>

tev:app a schema:WebApplication ;
    rdfs:label "Turtle Editor Viewer" ;
    schema:codeRepository gh:turtle-editor-viewer ;
    # [ ] is a blank node: described, with no IRI.
    schema:isBasedOn [
        rdfs:label "SemOps System" ;
        schema:codeRepository gh:SemopsSystem
    ] ;
    # An annotation: the triple is asserted, and {| |}
    # describes it through the reifier ~ tev:inBrowser.
    schema:featureList "Runs entirely in your browser"
        ~ tev:inBrowser {|
            schema:citation <https://semantechs.co.uk/turtle-editor-viewer/user-guide.html#security>
        |} .

# << >> reifies a triple without asserting it: the
# claim is described, but it is not in the graph.
# _:rumour is a blank node with a label, so the
# review below can refer to it.
<< tev:app tev:sendsYourDataTo tev:aServer ~ _:rumour >>
    a schema:Claim .

[] a schema:ClaimReview ;
    schema:itemReviewed _:rumour ;
    schema:reviewRating [ schema:alternateName "False" ] .
`
