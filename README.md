# APS Analyzer

A read-only Android app that analyses glucose, insulin, carb and loop data from AndroidAPS (AAPS), and explains repeating patterns in plain language.

**Status:** specification stage. There is no app to install yet.

## What it will do

- Import history from Nightscout and analyse it on the phone.
- Show standard reports such as time in range and the ambulatory glucose profile.
- Point out patterns, with the days and events behind each one.
- Compare periods, such as before and after a profile change.
- Support pregnancy targets and slow food absorption.

See [SPEC.md](SPEC.md) for the full specification.

## Safety

This is not a medical device and must not be used for treatment decisions. It does not control a pump, calculate doses or recommend setting values. Discuss any change to your treatment with your care team.

## Contributing data

Never commit real health data, Nightscout addresses or access tokens. Test data must be synthetic.
