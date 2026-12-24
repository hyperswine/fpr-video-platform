# Models

Small models of this project's protocols, written for the Sol Rewriting System
(SRS) that ships in `fpr`. Each states a promise as a property over every order
in which the steps can happen; the checker verifies it or prints the steps that
break it. A model is not the code: each file says in its header what it follows.

Run one from an fprisc checkout with `make srs` and `make srs-spot` built:
`./srs check PATH/TO/models/NAME.srs`. Files named `*-common.srs` and
`bool.srs` are imported by the others and are not run on their own.

| Model | Follows | Result |
| --- | --- | --- |
| `upload.srs` | `src/upload.fpr`: every piece carries its selection's number | verified |
| `upload-untagged.srs` | pieces that do not say which selection they belong to | violated: a piece of one file lands in another's upload |
