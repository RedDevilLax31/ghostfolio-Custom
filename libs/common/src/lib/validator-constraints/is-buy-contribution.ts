import {
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface
} from 'class-validator';

@ValidatorConstraint({ name: 'isBuyContribution' })
export class IsBuyContributionConstraint implements ValidatorConstraintInterface {
  public defaultMessage() {
    return 'personal contribution is only supported for BUY activities';
  }

  public validate(_: unknown, { object }: ValidationArguments) {
    return (object as { type?: string }).type === 'BUY';
  }
}
